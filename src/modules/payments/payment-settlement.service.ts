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

const RETRY_DELAY = 60 * 60 * 1000;
const MAX_ATTEMPTS = 4;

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
    // Persist the callback before making network requests so checks survive a restart.
    await this.prisma.payment.updateMany({
      where: {
        id,
        payCode,
        status: { in: ['PENDING', 'FAILED'] },
        verifiedAt: null,
        OR: [
          { verificationAttempts: 0, nextVerificationAt: null },
          ...(refId ? [{ refId: null }] : []),
        ],
      },
      data: refId
        ? { refId, verificationAttempts: 0, nextVerificationAt: new Date(now) }
        : {
            errorMessage: 'پرداخت در درگاه موفق نبوده است.',
            verificationAttempts: 1,
            nextVerificationAt: new Date(now + RETRY_DELAY),
          },
    });

    if (refId) await this.checkPayment(id);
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
        const awaitingSettlement =
          result.status === 'PENDING' && Boolean(result.verifiedAt);
        const updated = await tx.payment.update({
          where: { id },
          data: {
            ...result,
            verificationAttempts,
            nextVerificationAt:
              retry &&
              (awaitingSettlement || verificationAttempts < MAX_ATTEMPTS)
                ? new Date(Date.now() + RETRY_DELAY)
                : null,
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
          await this.webhook.enqueuePaymentWebhook(tx, updated.submissionId);
        }
      },
      { timeout: 65_000 },
    );
  }

  private async checkGateway(
    tx: Prisma.TransactionClient,
    payment: Payment,
    payCode: string,
  ): Promise<PaymentResult> {
    const initialReport = payment.refId
      ? null
      : await this.payping.getPaymentReport(payCode, tx);
    let refId = payment.refId;
    if (
      initialReport?.paymentStatus ===
        PaypingPaymentStatus.AwaitingVerification &&
      this.reportMatches(initialReport, payment) &&
      /^\d+$/.test(initialReport.refId)
    ) {
      refId = initialReport.refId;
    }

    let verifiedAt = payment.verifiedAt;
    let cardNumber = payment.cardNumber;
    let cardHashPan = payment.cardHashPan;
    let verifyError: string | undefined;
    const refToVerify = verifiedAt ? null : refId;
    if (refToVerify) {
      const verified = await this.payping.verifyPayment(
        refToVerify,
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
          return {
            status: 'FAILED',
            errorMessage: 'اطلاعات تأییدشدهٔ درگاه با سفارش تطابق ندارد.',
            retry: true,
          };
        }
        if (verified.amount !== payment.amount) {
          const reverse = await this.payping.reversePayment(
            refToVerify,
            payCode,
            tx,
          );
          return {
            status: reverse.success ? 'REVERSED' : 'FAILED',
            refId,
            errorMessage: reverse.success
              ? 'مبلغ پرداختی با سفارش مغایرت داشت و بازگشت وجه تأیید شد.'
              : 'مغایرت مبلغ پرداختی. بازگشت وجه تأیید نشد.',
          };
        }
        verifiedAt = new Date();
        cardNumber = verified.cardNumber ?? cardNumber;
        cardHashPan = verified.cardHashPan ?? cardHashPan;
      } else {
        verifyError = verified.errorMessage;
      }
    }

    // A report also reconciles Verify requests that succeeded at PayPing but lost their response.
    const report =
      !payment.refId && !refToVerify
        ? initialReport
        : await this.payping.getPaymentReport(payCode, tx);
    const checked = { refId, verifiedAt, cardNumber, cardHashPan };
    if (!report || !this.reportMatches(report, { ...payment, refId })) {
      return {
        ...checked,
        status: verifiedAt ? 'PENDING' : 'FAILED',
        errorMessage:
          verifyError || 'وضعیت تسویهٔ منطبق با سفارش از درگاه دریافت نشد.',
        retry: true,
      };
    }

    const reportRef =
      typeof report.refId === 'string' && /^\d+$/.test(report.refId)
        ? report.refId
        : null;
    if (report.paymentStatus === PaypingPaymentStatus.Reversed) {
      return {
        ...checked,
        status: 'REVERSED',
        refId: reportRef ?? refId,
        errorMessage: 'وجه پرداخت به خریدار برگشت داده شده است.',
      };
    }
    if (report.paymentStatus === PaypingPaymentStatus.Succeeded && reportRef) {
      const settledAt = new Date();
      return {
        ...checked,
        status: 'COMPLETED',
        refId: reportRef,
        verifiedAt: verifiedAt ?? settledAt,
        settledAt,
        cardNumber: cardNumber ?? report.cardNo,
        errorMessage: null,
      };
    }
    if (
      report.paymentStatus === PaypingPaymentStatus.AwaitingSettlement &&
      reportRef
    ) {
      return {
        ...checked,
        status: 'PENDING',
        refId: reportRef,
        verifiedAt: verifiedAt ?? new Date(),
        cardNumber: cardNumber ?? report.cardNo,
        errorMessage: null,
        retry: true,
      };
    }
    const failed = [
      PaypingPaymentStatus.Ready,
      PaypingPaymentStatus.Failed,
    ].includes(report.paymentStatus);
    return {
      ...checked,
      status: failed ? 'FAILED' : 'PENDING',
      errorMessage:
        verifyError || (failed ? 'پرداخت در گزارش درگاه موفق نیست.' : null),
      retry: true,
    };
  }

  private reportMatches(report: PaypingPaymentReport, payment: Payment) {
    return (
      report.code === payment.payCode &&
      report.clientRefId === payment.id &&
      report.amount === payment.amount * 10 &&
      (!report.refId || !payment.refId || report.refId === payment.refId)
    );
  }
}
