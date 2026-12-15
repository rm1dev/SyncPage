import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { PrismaService } from '../../common/prisma/prisma.service';

export interface CreatePaypingPaymentDto {
  amount: number; // مبلغ به تومان
  returnUrl: string;
  clientRefId?: string;
  isReversible?: boolean;
  payerIdentity?: string;
  payerName?: string;
  description?: string;
}

export interface PaypingVerifyResult {
  success: boolean;
  alreadyVerified?: boolean;
  retryable?: boolean;
  amount?: number;
  clientRefId?: string;
  paymentRefId?: number;
  cardNumber?: string;
  cardHashPan?: string;
  errorMessage?: string;
}

export interface PaypingReverseResult {
  success: boolean;
  errorMessage?: string;
}

export enum PaypingPaymentStatus {
  Ready = 0,
  AwaitingVerification = 5,
  Failed = 10,
  AwaitingSettlement = 15,
  Reversing = 20,
  Succeeded = 25,
  Reversed = 30,
}

export interface PaypingPaymentReport {
  code: string;
  amount: number; // The report API returns rials.
  clientRefId: string;
  refId?: string | number | null;
  paymentStatus: PaypingPaymentStatus;
  cardNo?: string | null;
}

@Injectable()
export class PaypingService {
  private readonly logger = new Logger(PaypingService.name);
  private readonly baseUrl = 'https://api.payping.ir';

  constructor(private readonly prisma: PrismaService) {}

  async getApiToken(
    db: Pick<Prisma.TransactionClient, 'systemSetting'> = this.prisma,
  ): Promise<string | null> {
    const setting = await db.systemSetting.findUnique({
      where: { key: 'PAYPING_API_TOKEN' },
    });
    return setting?.value || process.env.PAYPING_API_TOKEN || null;
  }

  async setApiToken(token: string): Promise<void> {
    const cleanToken = token.trim();
    await this.prisma.systemSetting.upsert({
      where: { key: 'PAYPING_API_TOKEN' },
      create: { key: 'PAYPING_API_TOKEN', value: cleanToken },
      update: { value: cleanToken },
    });

    if (process.env.NODE_ROLE !== 'EDGE') {
      try {
        await this.prisma.outboxEvent.create({
          data: {
            eventType: 'setting.sync',
            idempotencyKey: `setting:PAYPING_API_TOKEN:${Date.now()}`,
            payload: {
              key: 'PAYPING_API_TOKEN',
              value: cleanToken,
            },
          },
        });
      } catch (err) {
        this.logger.error(
          'Failed to enqueue PAYPING_API_TOKEN setting sync',
          err,
        );
      }
    }
  }

  async createPayment(
    dto: CreatePaypingPaymentDto,
    tokenOverride?: string,
  ): Promise<{ code: string; paymentUrl: string }> {
    const token = tokenOverride?.trim() || (await this.getApiToken());
    if (!token) {
      throw new Error(
        'کلید دسترسی درگاه پی‌پینگ (PAYPING_API_TOKEN) در تنظیمات سیستم وارد نشده است',
      );
    }

    try {
      const response = await axios.post(
        `${this.baseUrl}/v3/pay`,
        {
          amount: dto.amount,
          returnUrl: dto.returnUrl,
          clientRefId: dto.clientRefId,
          isReversible: dto.isReversible ?? false,
          payerIdentity: dto.payerIdentity,
          payerName: dto.payerName,
          description: dto.description || 'پرداخت آنلاین فرم',
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          timeout: 15000,
        },
      );

      const payload = this.asRecord(response.data);
      const code: unknown = payload?.paymentCode;
      const paymentUrl: unknown = payload?.url;
      if (
        typeof code !== 'string' ||
        !code.trim() ||
        typeof paymentUrl !== 'string' ||
        !paymentUrl.trim() ||
        !this.isPaypingPaymentUrl(paymentUrl)
      ) {
        throw new Error('کد یا لینک پرداخت معتبر از پی‌پینگ دریافت نشد');
      }

      return { code, paymentUrl };
    } catch (err) {
      const msg = this.extractErrorMessage(
        err,
        'خطا در اتصال به درگاه پی‌پینگ',
      );
      this.logger.error(`PayPing create payment failed: ${msg}`);
      throw new Error(msg);
    }
  }

  async verifyPayment(
    paymentRefId: string,
    paymentCode: string,
    amount: number,
    db?: Pick<Prisma.TransactionClient, 'systemSetting'>,
  ): Promise<PaypingVerifyResult> {
    const token = await this.getApiToken(db);
    if (!token) {
      return {
        success: false,
        errorMessage: 'کلید درگاه پی‌پینگ تنظیم نشده است',
      };
    }
    if (
      !paymentRefId?.trim() ||
      !paymentCode?.trim() ||
      !/^\d+$/.test(paymentRefId) ||
      !Number.isSafeInteger(Number(paymentRefId))
    ) {
      return {
        success: false,
        errorMessage:
          'کد رهگیری یا کد پرداخت پی‌پینگ برای تایید تراکنش معتبر نیست',
      };
    }

    try {
      const response = await axios.post(
        `${this.baseUrl}/v3/pay/verify`,
        {
          paymentRefId: Number(paymentRefId),
          paymentCode,
          amount,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          timeout: 15000,
        },
      );

      if (response.status !== 200) {
        this.logger.warn(
          `PayPing verify returned non-200 status=${response.status} for paymentRefId=${paymentRefId}, paymentCode=${paymentCode}`,
        );
        return {
          success: false,
          retryable: true,
          errorMessage:
            'درگاه هنوز نتیجه نهایی تأیید پرداخت را اعلام نکرده است.',
        };
      }

      return {
        success: true,
        ...this.extractVerifyPayload(response.data),
      };
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        const conflictData = this.asRecord(err.response.data);
        const metaData = this.asRecord(conflictData?.metaData);
        if (Number(metaData?.code) === 110) {
          const parsed = this.extractVerifyPayload(metaData?.message);
          if (
            parsed.clientRefId !== undefined &&
            parsed.paymentRefId !== undefined &&
            parsed.amount !== undefined
          ) {
            this.logger.log(
              `PayPing payment already verified (409/110) for paymentRefId=${paymentRefId}, paymentCode=${paymentCode}`,
            );
            return {
              success: true,
              alreadyVerified: true,
              ...parsed,
            };
          }
        }
      }

      const httpStatus = axios.isAxiosError(err)
        ? err.response?.status
        : undefined;
      const retryable =
        axios.isAxiosError(err) &&
        (!httpStatus ||
          httpStatus === 408 ||
          httpStatus === 429 ||
          httpStatus >= 500);
      const msg = this.extractErrorMessage(err, 'تراکنش توسط درگاه تایید نشد');
      this.logger.warn(
        `PayPing verify failed for paymentRefId=${paymentRefId}, paymentCode=${paymentCode}, status=${httpStatus ?? 'network'}: ${msg}`,
      );
      return {
        success: false,
        retryable,
        errorMessage: msg,
      };
    }
  }

  async getPaymentReport(
    paymentCode: string,
    db?: Pick<Prisma.TransactionClient, 'systemSetting'>,
  ): Promise<PaypingPaymentReport | null> {
    const token = await this.getApiToken(db);
    if (!token) return null;

    try {
      const { data } = await axios.get<PaypingPaymentReport>(
        `${this.baseUrl}/v3/report/${encodeURIComponent(paymentCode)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          timeout: 15000,
        },
      );
      return data ?? null;
    } catch (error) {
      const httpStatus = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      const message = this.extractErrorMessage(
        error,
        'خطا در استعلام تسویه از پی‌پینگ',
      );
      this.logger.warn(
        `PayPing report failed for paymentCode=${paymentCode}, status=${httpStatus ?? 'network'}: ${message}`,
      );
      return null;
    }
  }

  async reversePayment(
    paymentRefId: string,
    paymentCode: string,
    db?: Pick<Prisma.TransactionClient, 'systemSetting'>,
  ): Promise<PaypingReverseResult> {
    const token = await this.getApiToken(db);
    if (!token) {
      return {
        success: false,
        errorMessage: 'کلید درگاه پی‌پینگ تنظیم نشده است',
      };
    }

    try {
      await axios.post(
        `${this.baseUrl}/v3/pay/reverse`,
        {
          paymentRefId: Number(paymentRefId),
          paymentCode,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          timeout: 15000,
        },
      );

      return { success: true };
    } catch (err) {
      const msg = this.extractErrorMessage(
        err,
        'خطا در بازگشت وجه تراکنش (Reverse)',
      );
      this.logger.error(
        `PayPing reverse failed for paymentRefId=${paymentRefId}: ${msg}`,
      );
      return { success: false, errorMessage: msg };
    }
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        return null;
      }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return null;
  }

  private extractVerifyPayload(
    raw: unknown,
  ): Pick<
    PaypingVerifyResult,
    'amount' | 'clientRefId' | 'paymentRefId' | 'cardNumber' | 'cardHashPan'
  > {
    const data = this.asRecord(raw);
    if (!data) return {};

    const pick = (camel: string, pascal: string): unknown =>
      data[camel] ?? data[pascal];

    const parseAmount = (val: unknown): number | undefined => {
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
        const num = Number(val.trim());
        return Number.isFinite(num) ? num : undefined;
      }
      return undefined;
    };

    const parseRefId = (val: unknown): number | undefined => {
      if (typeof val === 'number' && Number.isSafeInteger(val)) return val;
      if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
        const num = Number(val.trim());
        return Number.isSafeInteger(num) ? num : undefined;
      }
      return undefined;
    };

    const parseText = (val: unknown): string | undefined => {
      if (typeof val === 'string') {
        const trimmed = val.trim();
        return trimmed ? trimmed : undefined;
      }
      return undefined;
    };

    return {
      amount: parseAmount(pick('amount', 'Amount')),
      clientRefId: parseText(pick('clientRefId', 'ClientRefId')),
      paymentRefId: parseRefId(pick('paymentRefId', 'PaymentRefId')),
      cardNumber: parseText(pick('cardNumber', 'CardNumber')),
      cardHashPan: parseText(pick('cardHashPan', 'CardHashPan')),
    };
  }

  private isPaypingPaymentUrl(value: string): boolean {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        (url.hostname === 'payping.ir' || url.hostname.endsWith('.payping.ir'))
      );
    } catch {
      return false;
    }
  }

  private extractErrorMessage(err: unknown, fallback: string): string {
    if (axios.isAxiosError(err)) {
      const data: unknown = err.response?.data;
      if (typeof data === 'string') return data;
      if (data && typeof data === 'object') {
        const values = Object.values(data);
        if (values.length > 0) {
          return values
            .map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
            .join(' - ');
        }
      }
      if (err.message) return err.message;
    } else if (err instanceof Error) {
      return err.message;
    }
    return fallback;
  }
}
