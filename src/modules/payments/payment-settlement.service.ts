import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Payment, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isEdge } from '../../config/role';
import { WebhookService } from '../form-engine/webhook.service';
import { enqueueSubmissionSync } from '../sync/submission-outbox';
import {
  PaypingPaymentReport,
  PaypingPaymentStatus,
  PaypingService,
} from './payping.service';

const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 180_000, 300_000];

type PaymentResult = Pick<Payment, 'status' | 'errorMessage'> &
  Partial<
    Pick<
      Payment,
      'verifiedAt' | 'settledAt' | 'refId' | 'cardNumber' | 'cardHashPan'
    >
  > & {
    retry?: boolean;
  };

@Injectable()
export class PaymentSettlementService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentSettlementService.name);
  private timer?: NodeJS.Timeout;
  private checkingPayments = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payping: PaypingService,
    private readonly webhook: WebhookService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.retryDuePayments(), 15_000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async receiveCallback(id: string, payCode: string, refId: string | null) {
    const now = Date.now();
    if (refId) {
      // Persist the callback before making network requests so checks survive a restart.
      await this.prisma.payment.updateMany({
        where: {
          id,
          payCode,
          status: { in: ['PENDING', 'FAILED'] },
          verifiedAt: null,
          OR: [
            { verificationAttempts: 0, nextVerificationAt: null },
            { refId: null },
          ],
        },
        data: {
          refId,
          verificationAttempts: 0,
          nextVerificationAt: new Date(now),
        },
      });
      // Immediately reconcile legacy stuck payments that were verified before settlement fix.
      await this.prisma.payment.updateMany({
        where: {
          id,
          payCode,
          status: 'PENDING',
          verifiedAt: { not: null },
        },
        data: { nextVerificationAt: new Date(now) },
      });

      await this.checkPayment(id);
    } else {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.payment.updateMany({
          where: {
            id,
            payCode,
            status: 'PENDING',
            verifiedAt: null,
            refId: null,
          },
          data: {
            status: 'FAILED',
            errorMessage: 'پرداخت در درگاه موفق نبوده است.',
            nextVerificationAt: null,
          },
        });
        if (count > 0 && isEdge()) {
          const updated = await tx.payment.findUniqueOrThrow({
            where: { id },
            include: { form: { select: { key: true } } },
          });
          const submission = await tx.formSubmission.update({
            where: { id: updated.submissionId },
            data: { syncVersion: { increment: 1 } },
          });
          await enqueueSubmissionSync(
            tx,
            submission,
            updated.form.key,
            process.env.EDGE_NODE_ID ?? null,
            updated,
          );
        }
      });
    }

    return this.prisma.payment.findUniqueOrThrow({ where: { id } });
  }

  async retryDuePayments() {
    if (this.checkingPayments) return;
    this.checkingPayments = true;
    try {
      const due = await this.prisma.payment.findMany({
        where: { nextVerificationAt: { lte: new Date() } },
        orderBy: { nextVerificationAt: 'asc' },
        take: 5,
        select: { id: true },
      });
      const results = await Promise.allSettled(
        due.map(({ id }) => this.checkPayment(id)),
      );
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          this.logger.error(
            `Failed to check payment ${due[index].id}`,
            result.reason,
          );
        }
      });
    } catch (error) {
      this.logger.error('Failed to load due payments', error);
    } finally {
      this.checkingPayments = false;
    }
  }

  private async checkPayment(id: string) {
    let shouldFlushPaymentWebhook = false;
    await this.prisma.$transaction(
      async (tx) => {
        const [due] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Payment"
          WHERE "id" = ${id} AND "nextVerificationAt" <= ${new Date()}
          FOR UPDATE SKIP LOCKED
        `;
        if (!due) return;

        const payment = await tx.payment.findUniqueOrThrow({
          where: { id },
          include: { form: { select: { key: true } } },
        });
        if (
          !payment.payCode ||
          payment.status === 'COMPLETED' ||
          payment.status === 'REVERSED'
        ) {
          await tx.payment.update({
            where: { id },
            data: { nextVerificationAt: null },
          });
          return;
        }

        const { retry, ...result } = await this.checkGateway(
          tx,
          payment,
          payment.payCode,
        );
        const verificationAttempts = payment.verificationAttempts + 1;
        const nextVerificationAt = retry
          ? this.nextRetryAt(verificationAttempts)
          : null;
        const exhausted =
          result.status === 'PENDING' &&
          !nextVerificationAt &&
          !result.verifiedAt;
        const updated = await tx.payment.update({
          where: { id },
          data: {
            ...result,
            ...(exhausted && {
              status: 'FAILED',
              errorMessage:
                result.errorMessage ||
                'تایید تراکنش از درگاه پرداخت انجام نشد.',
            }),
            verificationAttempts,
            nextVerificationAt,
          },
        });

        if (isEdge()) {
          const submission = await tx.formSubmission.update({
            where: { id: payment.submissionId },
            data: { syncVersion: { increment: 1 } },
          });
          await enqueueSubmissionSync(
            tx,
            submission,
            payment.form.key,
            process.env.EDGE_NODE_ID ?? null,
            updated,
          );
        } else if (updated.status === 'COMPLETED') {
          await tx.formSubmission.updateMany({
            where: {
              id: updated.submissionId,
              abandonedWebhookStatus: { in: ['PENDING', 'FAILED'] },
            },
            data: { abandonedWebhookStatus: null },
          });
          await this.webhook.enqueuePaymentWebhook(tx, updated.submissionId);
          shouldFlushPaymentWebhook = true;
        }
      },
      { timeout: 65_000 },
    );
    if (shouldFlushPaymentWebhook) {
      this.webhook.triggerPaymentWebhookFlush();
    }
  }

  private async checkGateway(
    tx: Prisma.TransactionClient,
    payment: Payment,
    payCode: string,
  ): Promise<PaymentResult> {
    if (payment.verifiedAt) {
      const report = await this.payping.getPaymentReport(payCode, tx);
      const reportMatched =
        report !== null && this.reportMatches(report, payment);
      if (
        reportMatched &&
        report.paymentStatus === PaypingPaymentStatus.Reversed
      ) {
        return {
          status: 'REVERSED',
          refId: this.normalizeRefId(report.refId) ?? payment.refId,
          verifiedAt: payment.verifiedAt,
          cardNumber: payment.cardNumber ?? report.cardNo ?? null,
          cardHashPan: payment.cardHashPan,
          errorMessage: 'وجه پرداخت به خریدار برگشت داده شده است.',
        };
      }
      return {
        status: 'COMPLETED',
        refId:
          (reportMatched && this.normalizeRefId(report.refId)) || payment.refId,
        verifiedAt: payment.verifiedAt,
        settledAt: payment.settledAt ?? new Date(),
        cardNumber:
          payment.cardNumber ??
          (reportMatched ? (report.cardNo ?? null) : null),
        cardHashPan: payment.cardHashPan,
        errorMessage: null,
      };
    }

    const initialReport = payment.refId
      ? null
      : await this.payping.getPaymentReport(payCode, tx);
    let refId = payment.refId;
    const initialReportRef = initialReport
      ? this.normalizeRefId(initialReport.refId)
      : null;
    if (
      initialReport?.paymentStatus ===
        PaypingPaymentStatus.AwaitingVerification &&
      this.reportMatches(initialReport, payment) &&
      initialReportRef
    ) {
      refId = initialReportRef;
    }

    const cardNumber = payment.cardNumber;
    const cardHashPan = payment.cardHashPan;
    let verifyError: string | undefined;
    let verifyRetryable = false;

    if (refId) {
      const verified = await this.payping.verifyPayment(
        refId,
        payCode,
        payment.amount,
        tx,
      );
      if (verified.success) {
        if (
          verified.clientRefId !== payment.id ||
          String(verified.paymentRefId) !== refId ||
          typeof verified.amount !== 'number' ||
          !Number.isFinite(verified.amount)
        ) {
          this.logger.warn(
            `PayPing verify response mismatch for payment=${payment.id}: expected clientRefId=${payment.id}, refId=${refId}, got clientRefId=${verified.clientRefId}, paymentRefId=${verified.paymentRefId}, amount=${verified.amount}`,
          );
          return {
            status: 'FAILED',
            refId,
            errorMessage: 'اطلاعات تأییدشدهٔ درگاه با سفارش تطابق ندارد.',
          };
        }
        if (verified.amount !== payment.amount) {
          const reverse = await this.payping.reversePayment(refId, payCode, tx);
          return {
            status: reverse.success ? 'REVERSED' : 'FAILED',
            refId,
            errorMessage: reverse.success
              ? 'مبلغ پرداختی با سفارش مغایرت داشت و بازگشت وجه تأیید شد.'
              : 'مغایرت مبلغ پرداختی. بازگشت وجه تأیید نشد.',
          };
        }
        const now = new Date();
        return {
          status: 'COMPLETED',
          refId,
          verifiedAt: now,
          settledAt: now,
          cardNumber: verified.cardNumber ?? cardNumber,
          cardHashPan: verified.cardHashPan ?? cardHashPan,
          errorMessage: null,
        };
      }
      verifyError = verified.errorMessage;
      verifyRetryable = Boolean(verified.retryable);
    }

    // Fallback reconciliation via report when verify failed/timed out/202-502 or refId was missing.
    const report =
      !payment.refId && !refId
        ? initialReport
        : await this.payping.getPaymentReport(payCode, tx);
    const checked = { refId, cardNumber, cardHashPan };

    if (report && this.reportMatches(report, { ...payment, refId })) {
      const reportRef = this.normalizeRefId(report.refId) ?? refId;
      if (report.paymentStatus === PaypingPaymentStatus.Reversed) {
        return {
          ...checked,
          status: 'REVERSED',
          refId: reportRef,
          errorMessage: 'وجه پرداخت به خریدار برگشت داده شده است.',
        };
      }
      if (
        (report.paymentStatus === PaypingPaymentStatus.Succeeded ||
          report.paymentStatus === PaypingPaymentStatus.AwaitingSettlement) &&
        reportRef
      ) {
        const now = new Date();
        return {
          ...checked,
          status: 'COMPLETED',
          refId: reportRef,
          verifiedAt: now,
          settledAt: now,
          cardNumber: cardNumber ?? report.cardNo ?? null,
          errorMessage: null,
        };
      }
      if (
        !verifyRetryable &&
        (report.paymentStatus === PaypingPaymentStatus.Ready ||
          report.paymentStatus === PaypingPaymentStatus.Failed)
      ) {
        return {
          ...checked,
          status: 'FAILED',
          errorMessage: verifyError || 'پرداخت در گزارش درگاه موفق نیست.',
        };
      }
    } else if (report) {
      this.logger.warn(
        `PayPing report mismatch for payment=${payment.id}: expected code=${payment.payCode}, clientRefId=${payment.id}, amount=${payment.amount * 10}, refId=${refId ?? 'null'}; got code=${report.code}, clientRefId=${report.clientRefId}, amount=${report.amount}, refId=${report.refId ?? 'null'}, status=${report.paymentStatus}`,
      );
    }

    if (verifyRetryable) {
      return {
        ...checked,
        status: 'PENDING',
        errorMessage:
          verifyError ||
          'درگاه هنوز نتیجه نهایی تأیید پرداخت را اعلام نکرده است.',
        retry: true,
      };
    }

    return {
      ...checked,
      status: 'FAILED',
      errorMessage: verifyError || 'تراکنش توسط درگاه تایید نشد.',
    };
  }

  private nextRetryAt(verificationAttempts: number): Date | null {
    const delay = RETRY_DELAYS_MS[verificationAttempts - 1];
    return delay ? new Date(Date.now() + delay) : null;
  }

  private normalizeRefId(value: unknown): string | null {
    if (typeof value === 'number') {
      return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return /^\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed))
        ? trimmed
        : null;
    }
    return null;
  }

  private reportMatches(report: PaypingPaymentReport, payment: Payment) {
    const rawReportRef =
      report.refId === undefined || report.refId === null
        ? ''
        : String(report.refId).trim();
    const reportRef = this.normalizeRefId(report.refId);
    return (
      report.code === payment.payCode &&
      report.clientRefId === payment.id &&
      report.amount === payment.amount * 10 &&
      (!rawReportRef ||
        (reportRef !== null && (!payment.refId || reportRef === payment.refId)))
    );
  }
}
