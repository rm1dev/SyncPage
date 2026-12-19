import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { Prisma, WebhookKind } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isMaster } from '../../config/role';
import { parseOrderQuantity } from './form-validation';
import { extractPhoneFromPayload } from './phone.util';
import {
  isJsonContentType,
  webhookHeaders,
  webhookMethod,
} from './webhook-config';
import {
  buildWebhookContext,
  computePaymentPricing,
  renderWebhookBody,
  renderWebhookHeaders,
  renderWebhookUrl,
  WebhookPaymentContext,
  WebhookTemplateContext,
  withoutUtmWhenDisabled,
} from './webhook-template';

const PAYMENT_WEBHOOK_EVENT = 'form.payment.webhook';
const ABANDONED_WEBHOOK_EVENT = 'form.abandoned.webhook';
const MAX_CONCURRENT_PAYMENT_WEBHOOKS = 5;
const MAX_PAYMENT_OUTBOX_ATTEMPTS = 3;
const MAX_CONCURRENT_ABANDONED_WEBHOOKS = 5;
const MAX_ABANDONED_OUTBOX_ATTEMPTS = 3;

export interface AbandonedWebhookOutboxPayload {
  submissionId: string;
  formId: string;
  productId: string;
  phone: string;
  cutoffKey: string;
  windowStart: string;
  windowEnd: string;
}

const NON_SECRET_HEADERS = new Set([
  'accept',
  'accept-charset',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'content-language',
  'content-type',
  'origin',
  'pragma',
  'referer',
  'user-agent',
  'x-requested-with',
]);

const SENSITIVE_QUERY_PARAM_RE =
  /(token|secret|pass|pwd|auth|key|sig|bearer|jwt|session|cookie)/i;

type WebhookPayment = WebhookPaymentContext;

@Injectable()
export class WebhookService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhookService.name);
  private paymentTimer?: NodeJS.Timeout;
  private abandonedTimer?: NodeJS.Timeout;
  private pollingPayments = false;
  private pollingAbandoned = false;
  private readonly activePaymentEvents = new Set<string>();
  private readonly activeAbandonedEvents = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (isMaster()) {
      this.paymentTimer = setInterval(
        () => void this.flushPaymentWebhooks(),
        5000,
      );
      this.abandonedTimer = setInterval(
        () => void this.flushAbandonedWebhooks(),
        5000,
      );
    }
  }

  onModuleDestroy() {
    clearInterval(this.paymentTimer);
    clearInterval(this.abandonedTimer);
  }

  triggerPaymentWebhookFlush() {
    if (isMaster()) {
      void this.flushPaymentWebhooks();
    }
  }

  triggerAbandonedWebhookFlush() {
    if (isMaster()) {
      void this.flushAbandonedWebhooks();
    }
  }

  async enqueueAbandonedWebhook(
    tx: Prisma.TransactionClient,
    params: AbandonedWebhookOutboxPayload,
  ) {
    await tx.outboxEvent.createMany({
      data: {
        eventType: ABANDONED_WEBHOOK_EVENT,
        idempotencyKey: `abandoned:${params.cutoffKey}:product:${params.productId}:phone:${params.phone}`,
        payload: params as unknown as Prisma.InputJsonValue,
      },
      skipDuplicates: true,
    });
  }

  async hasCompletedPaymentForPhoneAndProduct(
    productId: string,
    canonicalPhone: string,
    since: Date,
    db: Pick<Prisma.TransactionClient, 'payment'> = this.prisma,
  ): Promise<boolean> {
    const completed = await db.payment.findMany({
      where: {
        status: 'COMPLETED',
        productId,
        OR: [
          { createdAt: { gte: since } },
          { verifiedAt: { gte: since } },
          { settledAt: { gte: since } },
        ],
      },
      select: {
        form: { select: { otpField: true, body: true } },
        submission: { select: { payload: true } },
      },
    });
    for (const row of completed) {
      const payload =
        row.submission.payload &&
        typeof row.submission.payload === 'object' &&
        !Array.isArray(row.submission.payload)
          ? (row.submission.payload as Record<string, unknown>)
          : {};
      const extracted = extractPhoneFromPayload(row.form, payload);
      if (extracted?.canonical === canonicalPhone) {
        return true;
      }
    }
    return false;
  }

  async enqueuePaymentWebhook(
    tx: Prisma.TransactionClient,
    submissionId: string,
  ) {
    await tx.outboxEvent.createMany({
      data: {
        eventType: PAYMENT_WEBHOOK_EVENT,
        idempotencyKey: `submission:${submissionId}:payment-webhook`,
        payload: { submissionId },
      },
      skipDuplicates: true,
    });
  }

  async flushPaymentWebhooks() {
    if (this.pollingPayments) return;
    const availableSlots =
      MAX_CONCURRENT_PAYMENT_WEBHOOKS - this.activePaymentEvents.size;
    if (availableSlots <= 0) return;

    this.pollingPayments = true;
    try {
      const events = await this.prisma.outboxEvent.findMany({
        where: {
          eventType: PAYMENT_WEBHOOK_EVENT,
          status: 'PENDING',
          ...(this.activePaymentEvents.size > 0
            ? { id: { notIn: [...this.activePaymentEvents] } }
            : {}),
        },
        orderBy: { createdAt: 'asc' },
        take: availableSlots,
      });

      for (const event of events) {
        if (this.activePaymentEvents.has(event.id)) continue;
        this.activePaymentEvents.add(event.id);
        void this.processPaymentWebhookEvent(event);
      }
    } catch (error) {
      this.logger.error('Failed to load payment webhook queue', error);
    } finally {
      this.pollingPayments = false;
    }
  }

  private async processPaymentWebhookEvent(event: {
    id: string;
    payload: Prisma.JsonValue;
    attempts: number;
  }) {
    try {
      const payloadObj =
        event.payload &&
        typeof event.payload === 'object' &&
        !Array.isArray(event.payload)
          ? (event.payload as { submissionId?: unknown })
          : null;
      const submissionId =
        typeof payloadObj?.submissionId === 'string' &&
        payloadObj.submissionId.trim()
          ? payloadObj.submissionId.trim()
          : null;

      if (!submissionId) {
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'FAILED',
            attempts: { increment: 1 },
            lastError: 'Missing submissionId in payment webhook outbox payload',
          },
        });
        return;
      }

      const submission = await this.prisma.formSubmission.findUnique({
        where: { id: submissionId },
        include: {
          form: true,
          payment: { include: { product: true } },
        },
      });

      if (submission?.payment?.status === 'COMPLETED') {
        const alreadySent = submission.form.webhookUrl
          ? await this.prisma.webhookInvocation.findFirst({
              where: {
                submissionId,
                kind: WebhookKind.STANDARD,
                success: true,
              },
              select: { id: true },
            })
          : null;

        if (!alreadySent) {
          if (!submission.form.webhookUrl && !submission.form.googleSheetUrl) {
            this.logger.log(
              `Skipping payment webhook for submission ${submissionId}: form ${submission.form.key} has no webhookUrl or googleSheetUrl`,
            );
          } else {
            await this.dispatch(submission.form, {
              ...submission,
              payload: submission.payload as Record<string, unknown>,
            });
          }
        }
      }

      await this.prisma.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to process payment webhook outbox event ${event.id}: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );
      const nextAttempts = event.attempts + 1;
      await this.prisma.outboxEvent
        .update({
          where: { id: event.id },
          data: {
            attempts: { increment: 1 },
            lastError: message.slice(0, 1000),
            ...(nextAttempts >= MAX_PAYMENT_OUTBOX_ATTEMPTS
              ? { status: 'FAILED' }
              : {}),
          },
        })
        .catch((updateErr: unknown) => {
          const updateMsg =
            updateErr instanceof Error ? updateErr.message : String(updateErr);
          this.logger.error(
            `Failed to update payment webhook outbox event ${event.id}: ${updateMsg}`,
          );
        });
    } finally {
      this.activePaymentEvents.delete(event.id);
    }
  }

  async flushAbandonedWebhooks() {
    if (this.pollingAbandoned) return;
    const availableSlots =
      MAX_CONCURRENT_ABANDONED_WEBHOOKS - this.activeAbandonedEvents.size;
    if (availableSlots <= 0) return;

    this.pollingAbandoned = true;
    try {
      const events = await this.prisma.outboxEvent.findMany({
        where: {
          eventType: ABANDONED_WEBHOOK_EVENT,
          status: 'PENDING',
          ...(this.activeAbandonedEvents.size > 0
            ? { id: { notIn: [...this.activeAbandonedEvents] } }
            : {}),
        },
        orderBy: { createdAt: 'asc' },
        take: availableSlots,
      });

      for (const event of events) {
        if (this.activeAbandonedEvents.has(event.id)) continue;
        this.activeAbandonedEvents.add(event.id);
        void this.processAbandonedWebhookEvent(event);
      }
    } catch (error) {
      this.logger.error('Failed to load abandoned cart webhook queue', error);
    } finally {
      this.pollingAbandoned = false;
    }
  }

  private async processAbandonedWebhookEvent(event: {
    id: string;
    payload: Prisma.JsonValue;
    attempts: number;
  }) {
    try {
      const payloadObj =
        event.payload &&
        typeof event.payload === 'object' &&
        !Array.isArray(event.payload)
          ? (event.payload as Partial<AbandonedWebhookOutboxPayload>)
          : null;
      const submissionId =
        typeof payloadObj?.submissionId === 'string' &&
        payloadObj.submissionId.trim()
          ? payloadObj.submissionId.trim()
          : null;
      const productId =
        typeof payloadObj?.productId === 'string' && payloadObj.productId.trim()
          ? payloadObj.productId.trim()
          : null;
      const phone =
        typeof payloadObj?.phone === 'string' && payloadObj.phone.trim()
          ? payloadObj.phone.trim()
          : null;
      const windowStart =
        typeof payloadObj?.windowStart === 'string'
          ? new Date(payloadObj.windowStart)
          : null;

      if (
        !submissionId ||
        !productId ||
        !phone ||
        !windowStart ||
        isNaN(windowStart.getTime())
      ) {
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: 'FAILED',
            attempts: { increment: 1 },
            lastError: 'Invalid abandoned cart webhook outbox payload',
          },
        });
        return;
      }

      const submission = await this.prisma.formSubmission.findUnique({
        where: { id: submissionId },
        include: {
          form: {
            include: {
              formProducts: { include: { product: true } },
            },
          },
          payment: { include: { product: true } },
        },
      });

      if (
        !submission ||
        !submission.form.paymentEnabled ||
        !submission.form.abandonedCartEnabled ||
        !submission.form.abandonedWebhookUrl?.trim()
      ) {
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
        });
        return;
      }

      const isPaid =
        submission.payment?.status === 'COMPLETED' ||
        (await this.hasCompletedPaymentForPhoneAndProduct(
          productId,
          phone,
          windowStart,
        ));
      if (isPaid) {
        await this.prisma.formSubmission
          .updateMany({
            where: { id: submissionId, abandonedWebhookStatus: 'PENDING' },
            data: { abandonedWebhookStatus: null },
          })
          .catch(() => undefined);
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
        });
        return;
      }

      const alreadySent = await this.prisma.webhookInvocation.findFirst({
        where: {
          submissionId,
          kind: WebhookKind.ABANDONED_CART,
          success: true,
        },
        select: { id: true },
      });

      if (!alreadySent) {
        const effectivePayment = await this.buildEffectiveAbandonedPayment(
          submission,
          productId,
        );
        await this.dispatchAbandonedCart(submission.form, {
          id: submission.id,
          payload:
            submission.payload &&
            typeof submission.payload === 'object' &&
            !Array.isArray(submission.payload)
              ? submission.payload
              : {},
          createdAt: submission.createdAt,
          payment: effectivePayment,
        });
      }

      await this.prisma.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to process abandoned cart webhook outbox event ${event.id}: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );
      const nextAttempts = event.attempts + 1;
      await this.prisma.outboxEvent
        .update({
          where: { id: event.id },
          data: {
            attempts: { increment: 1 },
            lastError: message.slice(0, 1000),
            ...(nextAttempts >= MAX_ABANDONED_OUTBOX_ATTEMPTS
              ? { status: 'FAILED' }
              : {}),
          },
        })
        .catch((updateErr: unknown) => {
          const updateMsg =
            updateErr instanceof Error ? updateErr.message : String(updateErr);
          this.logger.error(
            `Failed to update abandoned cart webhook outbox event ${event.id}: ${updateMsg}`,
          );
        });
    } finally {
      this.activeAbandonedEvents.delete(event.id);
    }
  }

  private async buildEffectiveAbandonedPayment(
    submission: {
      payload: Prisma.JsonValue;
      payment?: WebhookPayment | null;
      form: {
        formProducts?: Array<{
          productId: string;
          product: {
            id: string;
            title: string;
            sku: string | null;
            price: number;
            specialPrice: number | null;
          };
        }>;
      };
    },
    fallbackProductId?: string,
  ): Promise<WebhookPayment | null> {
    if (submission.payment) {
      return submission.payment;
    }

    const payloadObj =
      submission.payload &&
      typeof submission.payload === 'object' &&
      !Array.isArray(submission.payload)
        ? (submission.payload as Record<string, unknown>)
        : {};
    const rawProductId =
      typeof payloadObj.productId === 'string' && payloadObj.productId.trim()
        ? payloadObj.productId.trim()
        : fallbackProductId;
    const matchedFormProduct = rawProductId
      ? submission.form.formProducts?.find(
          (fp) => fp.productId === rawProductId,
        )
      : submission.form.formProducts?.length === 1
        ? submission.form.formProducts[0]
        : undefined;

    let product = matchedFormProduct?.product ?? null;
    if (!product && rawProductId) {
      product = await this.prisma.product
        .findUnique({
          where: { id: rawProductId },
          select: {
            id: true,
            title: true,
            sku: true,
            price: true,
            specialPrice: true,
          },
        })
        .catch(() => null);
    }
    if (!product) {
      return null;
    }

    let quantity = 1;
    try {
      quantity = parseOrderQuantity(payloadObj.quantity);
    } catch {
      quantity = 1;
    }
    const unitFinalPrice = product.specialPrice ?? product.price;
    return {
      id: '',
      invoiceNumber: null,
      productId: product.id,
      quantity,
      unitPrice: product.price,
      unitSpecialPrice: product.specialPrice ?? null,
      amount: unitFinalPrice * quantity,
      status: 'ABANDONED',
      refId: null,
      cardNumber: null,
      errorMessage: null,
      verifiedAt: null,
      settledAt: null,
      product,
    };
  }

  async dispatchAbandonedCart(
    form: {
      title: string;
      key: string;
      slug?: string;
      abandonedWebhookUrl?: string | null;
      abandonedWebhookMethod?: string;
      abandonedWebhookHeaders?: unknown;
      abandonedWebhookBodyTemplate?: string | null;
      sendUtmToWebhook?: boolean;
    },
    submission: {
      id: string;
      payload: Record<string, unknown>;
      createdAt: Date;
      payment?: WebhookPayment | null;
    },
    db: Pick<
      Prisma.TransactionClient,
      'formSubmission' | 'webhookInvocation'
    > = this.prisma,
  ) {
    if (!form.abandonedWebhookUrl?.trim()) return;

    const maxRetries = 3;
    let attempts = 0;
    let success = false;
    let lastError: string | null = null;
    const ctx = buildWebhookContext(form, submission, {
      webhookKind: 'ABANDONED_CART',
    });
    const data = this.webhookData(form, submission, WebhookKind.ABANDONED_CART);

    while (attempts < maxRetries && !success) {
      attempts++;
      try {
        const result = await this.sendWebhook(
          form.abandonedWebhookUrl,
          data,
          ctx,
          form.abandonedWebhookMethod,
          form.abandonedWebhookHeaders,
          form.abandonedWebhookBodyTemplate,
        );
        await this.recordInvocation(
          submission.id,
          attempts,
          result,
          db,
          WebhookKind.ABANDONED_CART,
        );
        success = true;
        this.logger.log(
          `Abandoned cart webhook sent successfully for submission ${submission.id} on attempt ${attempts}`,
        );
      } catch (err: unknown) {
        const result = this.failedWebhookResult(
          form.abandonedWebhookUrl,
          data,
          ctx,
          err,
          form.abandonedWebhookMethod,
          form.abandonedWebhookHeaders,
          form.abandonedWebhookBodyTemplate,
        );
        await this.recordInvocation(
          submission.id,
          attempts,
          result,
          db,
          WebhookKind.ABANDONED_CART,
        );
        lastError = result.error;
        this.logger.error(
          `Abandoned cart webhook error for form ${form.key}, attempt ${attempts}: ${lastError}`,
        );

        if (attempts < maxRetries) {
          const delayMs = attempts * 60 * 1000;
          this.logger.log(
            `Waiting ${delayMs}ms before next abandoned cart webhook retry...`,
          );
          await new Promise((res) => setTimeout(res, delayMs));
        }
      }
    }

    await db.formSubmission
      .update({
        where: { id: submission.id },
        data: {
          abandonedWebhookStatus: success ? 'SENT' : 'FAILED',
          abandonedWebhookAttempts: attempts,
          abandonedWebhookLastError: lastError,
        },
      })
      .catch(() =>
        this.logger.error(
          'Failed to update submission abandoned webhook status',
        ),
      );
  }

  async dispatch(
    form: {
      title: string;
      key: string;
      slug?: string;
      webhookUrl?: string | null;
      webhookMethod?: string;
      webhookHeaders?: unknown;
      webhookBodyTemplate?: string | null;
      googleSheetUrl?: string | null;
      googleSheetMeta?: unknown;
      sendUtmToWebhook?: boolean;
      sendUtmToSheet?: boolean;
    },
    submission: {
      id: string;
      payload: Record<string, unknown>;
      createdAt: Date;
      payment?: WebhookPayment | null;
    },
    db: Pick<
      Prisma.TransactionClient,
      'formSubmission' | 'webhookInvocation'
    > = this.prisma,
  ) {
    let webhookFailed = false;
    let lastError: string | null = null;
    let attempts = 0;

    if (form.webhookUrl) {
      const maxRetries = 3;
      let success = false;
      const ctx = buildWebhookContext(form, submission);
      const data = this.webhookData(form, submission);

      while (attempts < maxRetries && !success) {
        attempts++;
        try {
          const result = await this.sendWebhook(
            form.webhookUrl,
            data,
            ctx,
            form.webhookMethod,
            form.webhookHeaders,
            form.webhookBodyTemplate,
          );
          await this.recordInvocation(submission.id, attempts, result, db);
          success = true;
          this.logger.log(
            `Webhook sent successfully for submission ${submission.id} on attempt ${attempts}`,
          );
        } catch (err: unknown) {
          const result = this.failedWebhookResult(
            form.webhookUrl,
            data,
            ctx,
            err,
            form.webhookMethod,
            form.webhookHeaders,
            form.webhookBodyTemplate,
          );
          await this.recordInvocation(submission.id, attempts, result, db);
          lastError = result.error;
          this.logger.error(
            `Webhook error for form ${form.key}, attempt ${attempts}: ${lastError}`,
          );

          if (attempts < maxRetries) {
            const delayMs = attempts * 60 * 1000;
            this.logger.log(
              `Waiting ${delayMs}ms before next webhook retry...`,
            );
            await new Promise((res) => setTimeout(res, delayMs));
          } else {
            webhookFailed = true;
          }
        }
      }
    }

    if (form.webhookUrl) {
      await db.formSubmission
        .update({
          where: { id: submission.id },
          data: {
            webhookStatus: webhookFailed ? 'FAILED' : 'SENT',
            webhookAttempts: attempts,
            webhookLastError: lastError,
          },
        })
        .catch(() =>
          this.logger.error('Failed to update submission webhook status'),
        );
    }

    if (form.googleSheetUrl) {
      const sheetPayload = withoutUtmWhenDisabled(
        submission.payload,
        form.sendUtmToSheet,
      );
      this.sendToGoogleSheet(
        form.googleSheetUrl,
        form.googleSheetMeta as {
          startRow?: number;
          columns?: Record<string, string>;
        } | null,
        sheetPayload,
      ).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Google Sheet sync error for form ${form.key}: ${msg}`,
        );
      });
    }
  }

  async retryFailedWebhook(
    submissionId: string,
    kind?: 'STANDARD' | 'ABANDONED_CART',
  ) {
    const submission = await this.prisma.formSubmission.findUnique({
      where: { id: submissionId },
      include: {
        form: {
          include: {
            formProducts: { include: { product: true } },
          },
        },
        payment: { include: { product: true } },
      },
    });

    if (!submission) {
      throw new Error('Submission or webhook config not found');
    }

    const targetKind: WebhookKind =
      kind === 'ABANDONED_CART' ||
      (!kind &&
        submission.webhookStatus !== 'FAILED' &&
        submission.abandonedWebhookStatus === 'FAILED')
        ? WebhookKind.ABANDONED_CART
        : WebhookKind.STANDARD;

    if (targetKind === WebhookKind.ABANDONED_CART) {
      if (!submission.form.abandonedWebhookUrl?.trim()) {
        throw new Error('Abandoned cart webhook config not found');
      }
      if (submission.payment?.status === 'COMPLETED') {
        throw new Error('پرداخت این سفارش قبلاً با موفقیت تکمیل شده است');
      }

      await this.prisma.formSubmission.update({
        where: { id: submissionId },
        data: {
          abandonedWebhookStatus: 'PENDING',
          abandonedWebhookAttempts: { increment: 1 },
        },
      });

      const effectivePayment =
        await this.buildEffectiveAbandonedPayment(submission);
      const normalizedSubmission = {
        id: submission.id,
        payload:
          submission.payload &&
          typeof submission.payload === 'object' &&
          !Array.isArray(submission.payload)
            ? (submission.payload as Record<string, unknown>)
            : {},
        createdAt: submission.createdAt,
        payment: effectivePayment,
      };
      const ctx = buildWebhookContext(submission.form, normalizedSubmission, {
        webhookKind: 'ABANDONED_CART',
      });
      const data = this.webhookData(
        submission.form,
        normalizedSubmission,
        WebhookKind.ABANDONED_CART,
      );
      const attempt = (submission.abandonedWebhookAttempts ?? 0) + 1;

      try {
        const result = await this.sendWebhook(
          submission.form.abandonedWebhookUrl,
          data,
          ctx,
          submission.form.abandonedWebhookMethod,
          submission.form.abandonedWebhookHeaders,
          submission.form.abandonedWebhookBodyTemplate,
        );
        await this.recordInvocation(
          submissionId,
          attempt,
          result,
          this.prisma,
          WebhookKind.ABANDONED_CART,
        );
        await this.prisma.formSubmission.update({
          where: { id: submissionId },
          data: {
            abandonedWebhookStatus: 'SENT',
            abandonedWebhookLastError: null,
          },
        });
        return { success: true };
      } catch (err: unknown) {
        const result = this.failedWebhookResult(
          submission.form.abandonedWebhookUrl,
          data,
          ctx,
          err,
          submission.form.abandonedWebhookMethod,
          submission.form.abandonedWebhookHeaders,
          submission.form.abandonedWebhookBodyTemplate,
        );
        await this.recordInvocation(
          submissionId,
          attempt,
          result,
          this.prisma,
          WebhookKind.ABANDONED_CART,
        );
        await this.prisma.formSubmission.update({
          where: { id: submissionId },
          data: {
            abandonedWebhookStatus: 'FAILED',
            abandonedWebhookLastError: result.error,
          },
        });
        throw new Error(result.error || 'Webhook request failed');
      }
    }

    if (!submission.form.webhookUrl) {
      throw new Error('Submission or webhook config not found');
    }
    if (
      (submission.form.paymentEnabled || submission.payment) &&
      submission.payment?.status !== 'COMPLETED'
    ) {
      throw new Error('Payment has not completed');
    }

    await this.prisma.formSubmission.update({
      where: { id: submissionId },
      data: { webhookStatus: 'PENDING', webhookAttempts: { increment: 1 } },
    });

    const normalizedSubmission = {
      ...submission,
      payload: submission.payload as Record<string, unknown>,
    };
    const ctx = buildWebhookContext(submission.form, normalizedSubmission);
    const data = this.webhookData(submission.form, normalizedSubmission);
    const attempt = submission.webhookAttempts + 1;

    try {
      const result = await this.sendWebhook(
        submission.form.webhookUrl,
        data,
        ctx,
        submission.form.webhookMethod,
        submission.form.webhookHeaders,
        submission.form.webhookBodyTemplate,
      );
      await this.recordInvocation(submissionId, attempt, result);
      await this.prisma.formSubmission.update({
        where: { id: submissionId },
        data: { webhookStatus: 'SENT', webhookLastError: null },
      });
      return { success: true };
    } catch (err: unknown) {
      const result = this.failedWebhookResult(
        submission.form.webhookUrl,
        data,
        ctx,
        err,
        submission.form.webhookMethod,
        submission.form.webhookHeaders,
        submission.form.webhookBodyTemplate,
      );
      await this.recordInvocation(submissionId, attempt, result);
      await this.prisma.formSubmission.update({
        where: { id: submissionId },
        data: { webhookStatus: 'FAILED', webhookLastError: result.error },
      });
      throw new Error(result.error || 'Webhook request failed');
    }
  }

  private webhookData(
    form: Parameters<WebhookService['dispatch']>[0],
    submission: Parameters<WebhookService['dispatch']>[1],
    kind: WebhookKind = WebhookKind.STANDARD,
  ) {
    const payment = submission.payment;
    const pricing = payment ? computePaymentPricing(payment) : null;
    if (kind === WebhookKind.ABANDONED_CART) {
      return {
        event: 'abandoned_cart',
        formKey: form.key,
        formTitle: form.title,
        submissionId: submission.id,
        payload: withoutUtmWhenDisabled(
          submission.payload,
          form.sendUtmToWebhook,
        ),
        createdAt: submission.createdAt.toISOString(),
        ...(payment &&
          pricing && {
            payment: {
              id: payment.id || null,
              invoiceNumber: payment.invoiceNumber ?? null,
              productId: payment.productId,
              productSku: payment.product?.sku ?? null,
              productTitle: payment.product?.title ?? null,
              quantity: pricing.quantity,
              unitPrice: pricing.unitPrice,
              unitSpecialPrice: pricing.unitSpecialPrice,
              totalDiscount: pricing.totalDiscount,
              amount: payment.amount,
              status: payment.status,
              paid: false,
              refId: payment.refId,
              errorMessage: payment.errorMessage ?? null,
              verifiedAt: payment.verifiedAt?.toISOString() ?? null,
              settledAt: payment.settledAt?.toISOString() ?? null,
            },
          }),
      };
    }

    return {
      formKey: form.key,
      formTitle: form.title,
      submissionId: submission.id,
      payload: withoutUtmWhenDisabled(
        submission.payload,
        form.sendUtmToWebhook,
      ),
      createdAt: submission.createdAt.toISOString(),
      ...(payment?.status === 'COMPLETED' &&
        pricing && {
          payment: {
            id: payment.id,
            invoiceNumber: payment.invoiceNumber ?? null,
            productId: payment.productId,
            productSku: payment.product?.sku ?? null,
            productTitle: payment.product?.title ?? null,
            quantity: pricing.quantity,
            unitPrice: pricing.unitPrice,
            unitSpecialPrice: pricing.unitSpecialPrice,
            totalDiscount: pricing.totalDiscount,
            amount: payment.amount,
            status: payment.status,
            refId: payment.refId,
            verifiedAt: payment.verifiedAt?.toISOString() ?? null,
            settledAt: payment.settledAt?.toISOString() ?? null,
          },
        }),
    };
  }

  private async sendWebhook(
    templateUrl: string,
    data: Record<string, unknown>,
    ctx: WebhookTemplateContext,
    configuredMethod?: string,
    configuredHeaders?: unknown,
    bodyTemplate?: string | null,
  ) {
    const method = webhookMethod(configuredMethod);
    const custom = renderWebhookHeaders(
      webhookHeaders(configuredHeaders ?? {}),
      ctx,
    );
    const customHeaderNames = Object.keys(custom);
    const secretValues = this.extractSecretValues(custom);
    const headers = Object.fromEntries(
      Object.entries({
        'Content-Type': 'application/json',
        'User-Agent': 'SyncPage-Webhook/1.0',
      }).map(([key, value]) => [key.toLowerCase(), value]),
    );
    for (const [key, value] of Object.entries(custom))
      headers[key.toLowerCase()] = value;
    const resolvedUrl = renderWebhookUrl(templateUrl, ctx);
    const bodyPayload = this.renderRequestBody(
      data,
      ctx,
      custom,
      configuredMethod,
      bodyTemplate,
    );
    const startedAt = Date.now();
    const response = await axios({
      method,
      url: resolvedUrl,
      ...(method === 'GET' ? {} : { data: bodyPayload }),
      timeout: 10000,
      headers,
      beforeRedirect: (options) => {
        const destination = new URL(
          `${options.protocol}//${options.hostname}${options.port ? ':' + options.port : ''}`,
        );
        if (destination.origin !== new URL(resolvedUrl).origin) {
          const redirectHeaders = (options.headers || {}) as Record<
            string,
            unknown
          >;
          for (const key of Object.keys(redirectHeaders)) {
            if (
              Object.keys(custom).some(
                (name) => name.toLowerCase() === key.toLowerCase(),
              )
            ) {
              delete redirectHeaders[key];
            }
          }
        }
      },
    });

    return {
      requestUrl: this.safeUrl(resolvedUrl, secretValues),
      requestBody: this.safeRequestBody(bodyPayload, secretValues),
      success: true,
      responseStatus: response.status,
      responseBody: this.scrubSecrets(
        this.serializeBody(response.data),
        secretValues,
      ),
      responseHeaders: this.safeHeaders(
        response.headers,
        customHeaderNames,
        secretValues,
      ),
      error: null,
      durationMs: Date.now() - startedAt,
    };
  }

  private renderRequestBody(
    data: Record<string, unknown>,
    ctx: WebhookTemplateContext,
    customHeaders: Record<string, string>,
    configuredMethod?: string,
    bodyTemplate?: string | null,
  ): string | undefined {
    if (webhookMethod(configuredMethod) === 'GET') {
      return undefined;
    }
    return bodyTemplate?.trim()
      ? renderWebhookBody(bodyTemplate, ctx, isJsonContentType(customHeaders))
      : JSON.stringify(data);
  }

  private safeRequestBody(
    bodyPayload: string | undefined,
    secretValues: string[],
  ): string | null {
    if (bodyPayload === undefined) {
      return null;
    }
    return this.scrubSecrets(this.serializeBody(bodyPayload), secretValues);
  }

  private failedWebhookResult(
    templateUrl: string,
    data: Record<string, unknown>,
    ctx: WebhookTemplateContext,
    err: unknown,
    configuredMethod?: string,
    configuredHeaders?: unknown,
    bodyTemplate?: string | null,
  ) {
    const custom = this.safeCustomHeadersForError(configuredHeaders, ctx);
    const customHeaderNames = Object.keys(custom);
    const secretValues = this.extractSecretValues(custom);
    let resolvedUrl = templateUrl;
    try {
      resolvedUrl = renderWebhookUrl(templateUrl, ctx);
    } catch {
      resolvedUrl = templateUrl;
    }
    let requestBody: string | null = null;
    try {
      const rendered = this.renderRequestBody(
        data,
        ctx,
        custom,
        configuredMethod,
        bodyTemplate,
      );
      requestBody = this.safeRequestBody(rendered, secretValues);
    } catch {
      requestBody = null;
    }
    const axiosError = axios.isAxiosError(err) ? (err as AxiosError) : null;
    const response = axiosError?.response;
    const errMsg = err instanceof Error ? err.message : '';
    const message = response
      ? `Webhook request failed (HTTP ${response.status})`
      : errMsg && !axiosError
        ? this.scrubSecrets(errMsg, secretValues) || 'Webhook request failed'
        : 'Webhook request failed';
    return {
      requestUrl: this.safeUrl(resolvedUrl, secretValues),
      requestBody,
      success: false,
      responseStatus: response?.status || null,
      responseBody: response
        ? this.scrubSecrets(this.serializeBody(response.data), secretValues)
        : null,
      responseHeaders: response
        ? this.safeHeaders(response.headers, customHeaderNames, secretValues)
        : null,
      error: message,
      durationMs: null,
    };
  }

  private async recordInvocation(
    submissionId: string,
    attempt: number,
    result: {
      requestUrl: string;
      requestBody: string | null;
      success: boolean;
      responseStatus: number | null;
      responseBody: string | null;
      responseHeaders: Record<string, string> | null;
      error: string | null;
      durationMs: number | null;
    },
    db: Pick<Prisma.TransactionClient, 'webhookInvocation'> = this.prisma,
    kind: WebhookKind = WebhookKind.STANDARD,
  ) {
    await db.webhookInvocation
      .create({
        data: {
          submissionId,
          kind,
          attempt,
          requestUrl: result.requestUrl,
          requestBody: result.requestBody,
          success: result.success,
          responseStatus: result.responseStatus,
          responseBody: result.responseBody,
          responseHeaders: result.responseHeaders
            ? (result.responseHeaders as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          error: result.error,
          durationMs: result.durationMs,
        },
      })
      .catch(() => this.logger.error('Failed to record webhook invocation'));
  }

  private extractSecretValues(headers: Record<string, string>): string[] {
    const secrets = new Set<string>();
    const addSecret = (raw: string) => {
      const trimmed = raw.trim();
      if (trimmed.length >= 6) {
        secrets.add(trimmed);
        const encoded = encodeURIComponent(trimmed);
        if (encoded !== trimmed && encoded.length >= 6) {
          secrets.add(encoded);
        }
      }
    };

    for (const [name, value] of Object.entries(headers)) {
      if (NON_SECRET_HEADERS.has(name.toLowerCase())) continue;
      const trimmed = value.trim();
      addSecret(trimmed);
      const schemeMatch = /^[A-Za-z0-9._-]+\s+(.+)$/.exec(trimmed);
      if (schemeMatch?.[1]) {
        addSecret(schemeMatch[1]);
      }
    }

    return [...secrets].sort((a, b) => b.length - a.length);
  }

  private scrubSecrets(
    value: string | null,
    secretValues: string[],
  ): string | null {
    if (value === null || secretValues.length === 0) return value;
    let result = value;
    for (const secret of secretValues) {
      result = result.split(secret).join('[redacted]');
    }
    return result;
  }

  private safeCustomHeadersForError(
    configuredHeaders: unknown,
    ctx: WebhookTemplateContext,
  ): Record<string, string> {
    try {
      return renderWebhookHeaders(webhookHeaders(configuredHeaders ?? {}), ctx);
    } catch {
      if (
        configuredHeaders &&
        typeof configuredHeaders === 'object' &&
        !Array.isArray(configuredHeaders)
      ) {
        const entries: [string, string][] = [];
        for (const [key, val] of Object.entries(configuredHeaders)) {
          if (typeof val === 'string') {
            entries.push([key, val]);
          }
        }
        return Object.fromEntries(entries);
      }
      return {};
    }
  }

  private safeUrl(value: string, secretValues: string[] = []): string {
    try {
      const url = new URL(value);
      url.username = '';
      url.password = '';
      url.hash = '';
      const nextParams = new URLSearchParams();
      const redactedSensitiveKeys = new Set<string>();
      for (const [key, val] of url.searchParams.entries()) {
        if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
          if (!redactedSensitiveKeys.has(key)) {
            redactedSensitiveKeys.add(key);
            nextParams.append(key, '[redacted]');
          }
        } else {
          nextParams.append(
            key,
            secretValues.length > 0
              ? (this.scrubSecrets(val, secretValues) ?? val)
              : val,
          );
        }
      }
      url.search = nextParams.toString();
      const sanitized = url.toString();
      return this.scrubSecrets(sanitized, secretValues) ?? sanitized;
    } catch {
      return '[Invalid webhook URL]';
    }
  }

  private serializeBody(value: unknown) {
    if (value === undefined || value === null) return null;
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    const body = raw.replace(/\0/g, '');
    return body.length > 10_000
      ? `${body.slice(0, 10_000)}\n[truncated]`
      : body;
  }

  private safeHeaders(
    headers: unknown,
    customHeaderNames: string[] = [],
    secretValues: string[] = [],
  ): Record<string, string> {
    const hidden = new Set([
      'authorization',
      'cookie',
      'set-cookie',
      'proxy-authorization',
      'x-api-key',
      'x-auth-token',
      'x-user-token',
      ...customHeaderNames
        .map((name) => name.toLowerCase())
        .filter((name) => !NON_SECRET_HEADERS.has(name)),
    ]);
    return Object.fromEntries(
      Object.entries((headers || {}) as Record<string, unknown>)
        .filter(([key]) => !hidden.has(key.toLowerCase()))
        .map(([key, value]) => {
          const str = (
            Array.isArray(value) ? value.join(', ') : String(value)
          ).replace(/\0/g, '');
          return [key, this.scrubSecrets(str, secretValues) ?? str];
        }),
    );
  }

  private async sendToGoogleSheet(
    sheetUrl: string,
    meta: { startRow?: number; columns?: Record<string, string> } | null,
    payload: Record<string, unknown>,
  ) {
    this.logger.log(
      `Forwarding submission to Google Sheet endpoint: ${sheetUrl}`,
    );
    await axios.post(
      sheetUrl,
      {
        payload,
        meta: { startRow: meta?.startRow || 2, columns: meta?.columns || {} },
        submittedAt: new Date().toISOString(),
      },
      { timeout: 15000, headers: { 'Content-Type': 'application/json' } },
    );
  }
}
