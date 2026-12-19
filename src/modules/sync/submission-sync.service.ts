import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WebhookService } from '../form-engine/webhook.service';
import { FormSubmissionSyncPayload } from './sync.types';

export class InvalidSubmissionSyncPayload extends BadRequestException {
  constructor() {
    super('Invalid form submission sync payload');
  }
}

@Injectable()
export class SubmissionSyncService {
  private readonly logger = new Logger(SubmissionSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhook: WebhookService,
  ) {}

  async receive(event?: Partial<FormSubmissionSyncPayload>) {
    const {
      idempotencyKey,
      submissionId,
      formKey,
      createdAt,
      syncVersion,
      otpStatus,
    } = event ?? {};
    if (
      !idempotencyKey ||
      !submissionId ||
      !formKey ||
      !createdAt ||
      typeof syncVersion !== 'number' ||
      !Number.isInteger(syncVersion) ||
      syncVersion < 1 ||
      !otpStatus ||
      !['NOT_REQUIRED', 'UNVERIFIED', 'VERIFIED'].includes(otpStatus)
    ) {
      throw new InvalidSubmissionSyncPayload();
    }

    const payment = event?.payment;
    const legacyCompletion =
      payment?.status === 'COMPLETED' && !payment.settledAt;
    const processedKey = legacyCompletion
      ? `submission:${submissionId}:payment:${payment.id}:completed`
      : idempotencyKey;
    const payload = { ...event?.payload };
    const created = new Date(createdAt);

    const result = await this.prisma.$transaction(async (tx) => {
      // Payment and form versions may arrive out of order over different transports.
      await tx.$queryRaw`
        SELECT true AS locked
        FROM pg_advisory_xact_lock(hashtextextended(${`submission-sync:${submissionId}`}, 0))
      `;
      const { count } = await tx.processedEvent.createMany({
        data: { idempotencyKey: processedKey },
        skipDuplicates: true,
      });
      if (!count) return { duplicate: true };

      const form = await tx.form.findUnique({ where: { key: formKey } });
      if (!form)
        throw new BadRequestException(`Form not found on master: ${formKey}`);

      const existing = await tx.formSubmission.findUnique({
        where: { id: submissionId },
        select: { syncVersion: true, payment: { select: { status: true } } },
      });
      const isNewer = !existing || syncVersion > existing.syncVersion;
      const applyLegacyPayment =
        legacyCompletion &&
        existing?.syncVersion === syncVersion &&
        existing.payment?.status !== 'COMPLETED' &&
        existing.payment?.status !== 'REVERSED';
      if (!isNewer && !applyLegacyPayment) return { duplicate: false };

      const edgeNode = event?.edgeNodeId
        ? await tx.edgeNode.findUnique({
            where: { id: event.edgeNodeId },
            select: { id: true },
          })
        : null;
      const edgeNodeId = edgeNode?.id ?? null;

      if (isNewer) {
        const submissionState = {
          edgeNodeId,
          payload: payload as Prisma.InputJsonValue,
          otpStatus,
          syncVersion,
          verifiedAt: event?.verifiedAt ? new Date(event.verifiedAt) : null,
        };
        await tx.formSubmission.upsert({
          where: { id: submissionId },
          create: {
            id: submissionId,
            formId: form.id,
            createdAt: created,
            ...submissionState,
          },
          update: submissionState,
        });
      }

      let enqueuedPaymentWebhook = false;
      if (payment) {
        const paymentState = {
          productId: payment.productId,
          amount: payment.amount,
          ...(payment.quantity !== undefined
            ? { quantity: payment.quantity }
            : {}),
          ...(payment.unitPrice !== undefined
            ? { unitPrice: payment.unitPrice ?? null }
            : {}),
          ...(payment.unitSpecialPrice !== undefined
            ? { unitSpecialPrice: payment.unitSpecialPrice ?? null }
            : {}),
          status: payment.status,
          payCode: payment.payCode ?? null,
          refId: payment.refId ?? null,
          clientRefId: payment.clientRefId ?? null,
          cardNumber: payment.cardNumber ?? null,
          cardHashPan: payment.cardHashPan ?? null,
          errorMessage: payment.errorMessage ?? null,
          verifiedAt: payment.verifiedAt ? new Date(payment.verifiedAt) : null,
          settledAt: payment.settledAt ? new Date(payment.settledAt) : null,
        };
        await tx.payment.upsert({
          where: { submissionId },
          create: {
            id: payment.id,
            submissionId,
            formId: form.id,
            productId: payment.productId,
            edgeNodeId,
            quantity: payment.quantity ?? 1,
            unitPrice: payment.unitPrice ?? null,
            unitSpecialPrice: payment.unitSpecialPrice ?? null,
            amount: payment.amount,
            status: payment.status,
            payCode: payment.payCode ?? null,
            refId: payment.refId ?? null,
            clientRefId: payment.clientRefId ?? null,
            cardNumber: payment.cardNumber ?? null,
            cardHashPan: payment.cardHashPan ?? null,
            errorMessage: payment.errorMessage ?? null,
            verifiedAt: payment.verifiedAt
              ? new Date(payment.verifiedAt)
              : null,
            settledAt: payment.settledAt ? new Date(payment.settledAt) : null,
          },
          update: paymentState,
        });

        if (payment.status === 'COMPLETED') {
          await tx.formSubmission.updateMany({
            where: {
              id: submissionId,
              abandonedWebhookStatus: { in: ['PENDING', 'FAILED'] },
            },
            data: { abandonedWebhookStatus: null },
          });
        }

        if (
          payment.status === 'COMPLETED' &&
          existing?.payment?.status !== 'COMPLETED'
        ) {
          await this.webhook.enqueuePaymentWebhook(tx, submissionId);
          enqueuedPaymentWebhook = true;
        }
      }

      return {
        duplicate: false,
        enqueuedPaymentWebhook,
        form: !form.paymentEnabled && !payment && !existing ? form : undefined,
      };
    });

    if (result.enqueuedPaymentWebhook) {
      this.webhook.triggerPaymentWebhookFlush();
    }

    if (result.form) {
      await this.webhook.dispatch(result.form, {
        id: submissionId,
        payload,
        createdAt: created,
      });
    }
    if (!result.duplicate)
      this.logger.log(`Form submission synced: ${submissionId}`);
    return { ok: true, duplicate: result.duplicate };
  }
}
