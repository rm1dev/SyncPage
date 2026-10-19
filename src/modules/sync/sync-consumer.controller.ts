import { Controller, Logger } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isEdge, isMaster } from '../../config/role';
import { LandingApplyService } from './landing-apply.service';
import { WebhookService } from '../form-engine/webhook.service';
import {
  FormSubmissionSyncPayload,
  FormSyncPayload,
  LandingSyncPayload,
} from './sync.types';

@Controller()
export class SyncConsumerController {
  private readonly logger = new Logger(SyncConsumerController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly landingApply: LandingApplyService,
    private readonly webhook: WebhookService,
  ) {}

  @EventPattern('landing.sync')
  async handleLandingSync(
    @Payload()
    raw: LandingSyncPayload | { pattern?: string; data?: LandingSyncPayload },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();
    const payload = this.unwrap<LandingSyncPayload>(raw);

    try {
      if (!isEdge()) {
        this.logger.warn('Ignoring landing.sync on non-EDGE node');
        channel.ack(originalMsg);
        return;
      }

      if (!payload?.idempotencyKey || !payload.slug || !payload.downloadUrl) {
        this.logger.error('Invalid landing.sync payload');
        channel.ack(originalMsg);
        return;
      }

      if (await this.landingApply.alreadyProcessed(payload.idempotencyKey)) {
        channel.ack(originalMsg);
        return;
      }

      // Additional safety check to prevent infinite loops from same message
      const ackKey = `sync-ack-${payload.idempotencyKey}`;
      const globalAny = global as any;
      globalAny[ackKey] = (globalAny[ackKey] || 0) + 1;
      if (globalAny[ackKey] > 5) {
        this.logger.error(
          `Too many failures for ${payload.idempotencyKey}. Dropping message to prevent infinite loop.`,
        );
        await this.landingApply.markProcessed(payload.idempotencyKey);
        channel.ack(originalMsg);
        return;
      }

      await this.landingApply.applyLanding(payload);
      await this.landingApply.markProcessed(payload.idempotencyKey);
      this.logger.log(
        `Landing synced on edge: ${payload.slug} v${payload.version}`,
      );
      channel.ack(originalMsg);
    } catch (err) {
      this.fail(err, channel, originalMsg);
    }
  }

  @EventPattern('landing.delete')
  async handleLandingDelete(
    @Payload()
    raw:
      | { slug: string; idempotencyKey: string }
      | { pattern?: string; data?: { slug: string; idempotencyKey: string } },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();
    const payload = this.unwrap<{ slug: string; idempotencyKey: string }>(raw);

    try {
      if (!isEdge()) {
        this.logger.warn('Ignoring landing.delete on non-EDGE node');
        channel.ack(originalMsg);
        return;
      }

      if (!payload?.idempotencyKey || !payload.slug) {
        this.logger.error('Invalid landing.delete payload');
        channel.ack(originalMsg);
        return;
      }

      if (await this.landingApply.alreadyProcessed(payload.idempotencyKey)) {
        channel.ack(originalMsg);
        return;
      }

      await this.landingApply.deleteLanding(payload);
      await this.landingApply.markProcessed(payload.idempotencyKey);
      this.logger.log(`Landing deleted on edge: ${payload.slug}`);
      channel.ack(originalMsg);
    } catch (err) {
      this.fail(err, channel, originalMsg);
    }
  }

  @EventPattern('form.sync')
  async handleFormSync(
    @Payload()
    raw: FormSyncPayload | { pattern?: string; data?: FormSyncPayload },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();
    const payload = this.unwrap<FormSyncPayload>(raw);

    try {
      if (!isEdge()) {
        this.logger.warn('Ignoring form.sync on non-EDGE node');
        channel.ack(originalMsg);
        return;
      }

      if (!payload?.idempotencyKey || !payload.key || !payload.action) {
        this.logger.error('Invalid form.sync payload');
        channel.ack(originalMsg);
        return;
      }

      if (await this.landingApply.alreadyProcessed(payload.idempotencyKey)) {
        channel.ack(originalMsg);
        return;
      }

      if (payload.action === 'delete') {
        await this.prisma.form.deleteMany({ where: { key: payload.key } });
      } else if (payload.form) {
        const categoryId = payload.form.category
          ? (
              await this.prisma.category.upsert({
                where: {
                  normalizedName:
                    payload.form.category.toLocaleLowerCase('fa-IR'),
                },
                create: {
                  name: payload.form.category,
                  normalizedName:
                    payload.form.category.toLocaleLowerCase('fa-IR'),
                },
                update: {},
              })
            ).id
          : null;
        await this.prisma.form.upsert({
          where: { key: payload.form.key },
          create: {
            id: payload.form.id,
            title: payload.form.title,
            categoryId,
            key: payload.form.key,
            slug: payload.form.slug,
            body: payload.form.body as Prisma.InputJsonValue,
            webhookUrl: payload.form.webhookUrl || null,
            ...(payload.form.webhookMethod !== undefined
              ? { webhookMethod: payload.form.webhookMethod }
              : {}),
            googleSheetUrl: payload.form.googleSheetUrl || null,
            googleSheetMeta: payload.form.googleSheetMeta
              ? (payload.form.googleSheetMeta as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            otpEnabled: payload.form.otpEnabled || false,
            otpField: payload.form.otpField || 'mobile',
            otpTemplate: payload.form.otpTemplate || 'verify',
            otpLength: payload.form.otpLength || 5,
            sendUtmToWebhook: payload.form.sendUtmToWebhook ?? true,
            sendUtmToSheet: payload.form.sendUtmToSheet ?? true,
            paymentEnabled: payload.form.paymentEnabled || false,
          },
          update: {
            title: payload.form.title,
            ...(Object.prototype.hasOwnProperty.call(payload.form, 'category')
              ? { categoryId }
              : {}),
            slug: payload.form.slug,
            body: payload.form.body as Prisma.InputJsonValue,
            webhookUrl: payload.form.webhookUrl || null,
            ...(payload.form.webhookMethod !== undefined
              ? { webhookMethod: payload.form.webhookMethod }
              : {}),
            googleSheetUrl: payload.form.googleSheetUrl || null,
            googleSheetMeta: payload.form.googleSheetMeta
              ? (payload.form.googleSheetMeta as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            otpEnabled: payload.form.otpEnabled || false,
            otpField: payload.form.otpField || 'mobile',
            otpTemplate: payload.form.otpTemplate || 'verify',
            otpLength: payload.form.otpLength || 5,
            sendUtmToWebhook: payload.form.sendUtmToWebhook ?? true,
            sendUtmToSheet: payload.form.sendUtmToSheet ?? true,
            paymentEnabled: payload.form.paymentEnabled || false,
          },
        });

        if (Array.isArray(payload.form.productIds)) {
          const formRecord = await this.prisma.form.findUnique({
            where: { key: payload.form.key },
          });
          if (formRecord) {
            await this.prisma.formProduct.deleteMany({
              where: { formId: formRecord.id },
            });
            if (payload.form.productIds.length > 0) {
              await this.prisma.formProduct.createMany({
                data: payload.form.productIds.map((productId) => ({
                  formId: formRecord.id,
                  productId,
                })),
                skipDuplicates: true,
              });
            }
          }
        }
      }

      await this.landingApply.markProcessed(payload.idempotencyKey);
      this.logger.log(
        `Form synced on edge: ${payload.key} (${payload.action})`,
      );
      channel.ack(originalMsg);
    } catch (err) {
      this.fail(err, channel, originalMsg);
    }
  }

  @EventPattern('product.sync')
  async handleProductSync(
    @Payload()
    payload: {
      idempotencyKey: string;
      action: 'upsert' | 'delete';
      id: string;
      product?: {
        id: string;
        title: string;
        price: number;
        specialPrice: number | null;
        description: string | null;
      };
    },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();

    try {
      if (!isEdge()) {
        this.logger.warn('Ignoring product.sync on non-EDGE node');
        channel.ack(originalMsg);
        return;
      }

      if (!payload?.idempotencyKey || !payload.id || !payload.action) {
        this.logger.error('Invalid product.sync payload');
        channel.ack(originalMsg);
        return;
      }

      if (await this.landingApply.alreadyProcessed(payload.idempotencyKey)) {
        channel.ack(originalMsg);
        return;
      }

      if (payload.action === 'delete') {
        await this.prisma.product.deleteMany({ where: { id: payload.id } });
      } else if (payload.product) {
        // قاعده «قیمت ویژه نباید از قیمت اصلی بیشتر باشد» سمت Edge هم اعمال می‌شود
        // تا یک payload نامعتبر از سینک نتواند ردیف مغایر با قاعده بسازد.
        let specialPrice = payload.product.specialPrice ?? null;
        if (specialPrice != null && specialPrice > payload.product.price) {
          this.logger.warn(
            `Ignoring invalid specialPrice on edge sync: ${payload.id} (specialPrice=${specialPrice} > price=${payload.product.price})`,
          );
          specialPrice = null;
        }

        await this.prisma.product.upsert({
          where: { id: payload.product.id },
          create: {
            id: payload.product.id,
            title: payload.product.title,
            price: payload.product.price,
            specialPrice,
            description: payload.product.description,
          },
          update: {
            title: payload.product.title,
            price: payload.product.price,
            specialPrice,
            description: payload.product.description,
          },
        });
      }

      await this.landingApply.markProcessed(payload.idempotencyKey);
      this.logger.log(
        `Product synced on edge: ${payload.id} (${payload.action})`,
      );
      channel.ack(originalMsg);
    } catch (err) {
      this.fail(err, channel, originalMsg);
    }
  }

  @EventPattern('setting.sync')
  async handleSettingSync(
    @Payload()
    raw:
      | { key: string; value: string }
      | { pattern?: string; data?: { key: string; value: string } },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();
    const payload = this.unwrap<{ key: string; value: string }>(raw);

    try {
      if (!isEdge()) {
        this.logger.warn('Ignoring setting.sync on non-EDGE node');
        channel.ack(originalMsg);
        return;
      }

      if (!payload?.key || !payload.value) {
        this.logger.error('Invalid setting.sync payload');
        channel.ack(originalMsg);
        return;
      }

      await this.prisma.systemSetting.upsert({
        where: { key: payload.key },
        create: { key: payload.key, value: payload.value },
        update: { value: payload.value },
      });

      this.logger.log(`Setting synced on edge: ${payload.key}`);
      channel.ack(originalMsg);
    } catch (err) {
      this.fail(err, channel, originalMsg);
    }
  }

  @EventPattern('form.submission.sync')
  async handleFormSubmissionSync(
    @Payload()
    raw:
      | FormSubmissionSyncPayload
      | { pattern?: string; data?: FormSubmissionSyncPayload },
    @Ctx() context: RmqContext,
  ) {
    const channel = context.getChannelRef();
    const originalMsg = context.getMessage();
    const payloadRaw = this.unwrap<FormSubmissionSyncPayload>(raw);

    try {
      if (!isMaster()) {
        this.logger.warn('Ignoring form.submission.sync on non-MASTER node');
        channel.ack(originalMsg);
        return;
      }

      if (
        !payloadRaw?.idempotencyKey ||
        !payloadRaw.submissionId ||
        !payloadRaw.formKey ||
        !payloadRaw.createdAt ||
        !Number.isInteger(payloadRaw.syncVersion) ||
        payloadRaw.syncVersion < 1 ||
        !['NOT_REQUIRED', 'UNVERIFIED', 'VERIFIED'].includes(
          payloadRaw.otpStatus,
        )
      ) {
        this.logger.error('Invalid form.submission.sync payload');
        channel.ack(originalMsg);
        return;
      }

      if (await this.landingApply.alreadyProcessed(payloadRaw.idempotencyKey)) {
        channel.ack(originalMsg);
        return;
      }

      const form = await this.prisma.form.findUnique({
        where: { key: payloadRaw.formKey },
      });
      if (!form) {
        throw new Error(`Form not found on master: ${payloadRaw.formKey}`);
      }

      const payload = { ...payloadRaw.payload };
      const existing = await this.prisma.formSubmission.findUnique({
        where: { id: payloadRaw.submissionId },
      });
      const isNewer =
        !existing || payloadRaw.syncVersion > existing.syncVersion;

      if (isNewer) {
        let edgeNodeIdToSave = payloadRaw.edgeNodeId || null;
        if (edgeNodeIdToSave) {
          const nodeExists = await this.prisma.edgeNode.findUnique({
            where: { id: edgeNodeIdToSave },
            select: { id: true },
          });
          if (!nodeExists) {
            edgeNodeIdToSave = null;
          }
        }

        await this.prisma.formSubmission.upsert({
          where: { id: payloadRaw.submissionId },
          create: {
            id: payloadRaw.submissionId,
            formId: form.id,
            edgeNodeId: edgeNodeIdToSave,
            payload: payload as Prisma.InputJsonValue,
            otpStatus: payloadRaw.otpStatus,
            syncVersion: payloadRaw.syncVersion,
            createdAt: new Date(payloadRaw.createdAt),
            verifiedAt: payloadRaw.verifiedAt
              ? new Date(payloadRaw.verifiedAt)
              : null,
          },
          update: {
            edgeNodeId: edgeNodeIdToSave,
            otpStatus: payloadRaw.otpStatus,
            syncVersion: payloadRaw.syncVersion,
            verifiedAt: payloadRaw.verifiedAt
              ? new Date(payloadRaw.verifiedAt)
              : null,
          },
        });

        if (payloadRaw.payment) {
          const p = payloadRaw.payment;
          await this.prisma.payment.upsert({
            where: { submissionId: payloadRaw.submissionId },
            create: {
              id: p.id,
              submissionId: payloadRaw.submissionId,
              formId: form.id,
              productId: p.productId,
              edgeNodeId: edgeNodeIdToSave,
              amount: p.amount,
              status: p.status as any,
              payCode: p.payCode || null,
              refId: p.refId || null,
              clientRefId: p.clientRefId || null,
              cardNumber: p.cardNumber || null,
              cardHashPan: p.cardHashPan || null,
              errorMessage: p.errorMessage || null,
              verifiedAt: p.verifiedAt ? new Date(p.verifiedAt) : null,
            },
            update: {
              status: p.status as any,
              payCode: p.payCode || null,
              refId: p.refId || null,
              cardNumber: p.cardNumber || null,
              cardHashPan: p.cardHashPan || null,
              errorMessage: p.errorMessage || null,
              verifiedAt: p.verifiedAt ? new Date(p.verifiedAt) : null,
            },
          });
        }
      }

      await this.landingApply.markProcessed(payloadRaw.idempotencyKey);
      this.logger.log(
        `Form submission synced on master: ${payloadRaw.submissionId}`,
      );

      // فرم دارای پرداخت فقط در صورت پرداخت موفق ارسال می‌شود
      const shouldDispatch = form.paymentEnabled
        ? payloadRaw.payment?.status === 'COMPLETED'
        : !existing && isNewer;

      if (shouldDispatch) {
        await this.webhook.dispatch(form, {
          id: payloadRaw.submissionId,
          payload,
          createdAt: new Date(payloadRaw.createdAt),
        });
      }

      channel.ack(originalMsg);
    } catch (err) {
      this.fail(err, channel, originalMsg);
    }
  }

  private unwrap<T>(raw: T | { pattern?: string; data?: T }): T {
    if (raw && typeof raw === 'object' && 'data' in raw && raw.data) {
      return raw.data;
    }
    return raw as T;
  }

  private fail(
    err: unknown,
    channel: {
      nack: (msg: unknown, allUpTo: boolean, requeue: boolean) => void;
      ack: (msg: unknown) => void;
    },
    originalMsg: unknown,
  ) {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error(`Sync failed: ${message}`);

    // Check if it's a checksum mismatch or another non-recoverable error
    if (message.includes('Checksum mismatch')) {
      this.logger.error(`Non-recoverable error: dropping message.`);
      channel.ack(originalMsg);
    } else {
      channel.nack(originalMsg, false, true);
    }
  }
}
