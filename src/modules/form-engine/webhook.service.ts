import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { Payment, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isMaster } from '../../config/role';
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

type WebhookPayment = WebhookPaymentContext;

@Injectable()
export class WebhookService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhookService.name);
  private paymentTimer?: NodeJS.Timeout;
  private sendingPayments = false;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    if (isMaster()) {
      this.paymentTimer = setInterval(
        () => void this.flushPaymentWebhooks(),
        5000,
      );
    }
  }

  onModuleDestroy() {
    clearInterval(this.paymentTimer);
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
    if (this.sendingPayments) return;
    this.sendingPayments = true;
    try {
      await this.prisma.$transaction(
        async (tx) => {
          // Keep the outbox row pending if the process exits during delivery.
          const [event] = await tx.$queryRaw<
            { id: string; payload: { submissionId: string } }[]
          >`
          SELECT "id", "payload" FROM "OutboxEvent"
          WHERE "eventType" = ${PAYMENT_WEBHOOK_EVENT} AND "status" = 'PENDING'
          ORDER BY "createdAt"
          LIMIT 1 FOR UPDATE SKIP LOCKED
        `;
          if (!event) return;
          const submission = await tx.formSubmission.findUnique({
            where: { id: event.payload.submissionId },
            include: {
              form: true,
              payment: { include: { product: true } },
            },
          });
          if (submission?.payment?.status === 'COMPLETED') {
            await this.dispatch(
              submission.form,
              {
                ...submission,
                payload: submission.payload as Record<string, unknown>,
              },
              tx,
            );
          }
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: { status: 'SENT', attempts: { increment: 1 } },
          });
        },
        { timeout: 240_000 },
      );
    } catch (error) {
      this.logger.error('Failed to process payment webhook', error);
    } finally {
      this.sendingPayments = false;
    }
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
            ctx,
            err,
            form.webhookHeaders,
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
        .catch((e) =>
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
      ).catch((err) => {
        this.logger.error(
          `Google Sheet sync error for form ${form.key}: ${err.message}`,
        );
      });
    }
  }

  async retryFailedWebhook(submissionId: string) {
    const submission = await this.prisma.formSubmission.findUnique({
      where: { id: submissionId },
      include: { form: true, payment: { include: { product: true } } },
    });

    if (!submission || !submission.form.webhookUrl) {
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
        ctx,
        err,
        submission.form.webhookHeaders,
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
  ) {
    const payment = submission.payment;
    const pricing = payment ? computePaymentPricing(payment) : null;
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
    const confidential = Object.keys(custom).length > 0;
    const headers = Object.fromEntries(
      Object.entries({
        'Content-Type': 'application/json',
        'User-Agent': 'SyncPage-Webhook/1.0',
      }).map(([key, value]) => [key.toLowerCase(), value]),
    );
    for (const [key, value] of Object.entries(custom))
      headers[key.toLowerCase()] = value;
    const resolvedUrl = renderWebhookUrl(templateUrl, ctx);
    const bodyPayload =
      method === 'GET'
        ? undefined
        : bodyTemplate?.trim()
          ? renderWebhookBody(bodyTemplate, ctx, isJsonContentType(custom))
          : JSON.stringify(data);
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
          for (const key of Object.keys(options.headers || {})) {
            if (
              Object.keys(custom).some(
                (name) => name.toLowerCase() === key.toLowerCase(),
              )
            ) {
              delete options.headers[key];
            }
          }
        }
      },
    });

    return {
      requestUrl: this.safeUrl(resolvedUrl, confidential),
      success: true,
      responseStatus: response.status,
      responseBody: confidential
        ? '[Response omitted: custom webhook headers]'
        : this.serializeBody(response.data),
      responseHeaders: confidential ? null : this.safeHeaders(response.headers),
      error: null,
      durationMs: Date.now() - startedAt,
    };
  }

  private failedWebhookResult(
    templateUrl: string,
    ctx: WebhookTemplateContext,
    err: unknown,
    configuredHeaders?: unknown,
  ) {
    const confidential =
      !!configuredHeaders && Object.keys(configuredHeaders).length > 0;
    const axiosError = axios.isAxiosError(err) ? (err as AxiosError) : null;
    const response = axiosError?.response;
    const errMsg = err instanceof Error ? err.message : '';
    const message = response
      ? `Webhook request failed (HTTP ${response.status})`
      : errMsg && !axiosError
        ? errMsg
        : 'Webhook request failed';
    return {
      requestUrl: this.safeUrl(
        renderWebhookUrl(templateUrl, ctx),
        confidential,
      ),
      success: false,
      responseStatus: response?.status || null,
      responseBody: confidential
        ? '[Response omitted: custom webhook headers]'
        : response
          ? this.serializeBody(response.data)
          : null,
      responseHeaders:
        !confidential && response ? this.safeHeaders(response.headers) : null,
      error: message,
      durationMs: null,
    };
  }

  private async recordInvocation(
    submissionId: string,
    attempt: number,
    result: {
      requestUrl: string;
      success: boolean;
      responseStatus: number | null;
      responseBody: string | null;
      responseHeaders: Record<string, string> | null;
      error: string | null;
      durationMs: number | null;
    },
    db: Pick<Prisma.TransactionClient, 'webhookInvocation'> = this.prisma,
  ) {
    await db.webhookInvocation
      .create({
        data: {
          submissionId,
          attempt,
          requestUrl: result.requestUrl,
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
      .catch((error) =>
        this.logger.error('Failed to record webhook invocation'),
      );
  }

  private safeUrl(value: string, confidential: boolean) {
    // A receiver can echo credentials anywhere; authenticated deliveries keep no URL snapshot.
    if (confidential) return '[Webhook URL omitted: custom headers]';
    try {
      const url = new URL(value);
      url.username = '';
      url.password = '';
      url.hash = '';
      for (const key of [...url.searchParams.keys()])
        url.searchParams.set(key, '[redacted]');
      return url.toString();
    } catch {
      return '[Invalid webhook URL]';
    }
  }

  private serializeBody(value: unknown) {
    if (value === undefined || value === null) return null;
    const body = typeof value === 'string' ? value : JSON.stringify(value);
    return body.length > 10_000
      ? `${body.slice(0, 10_000)}\n[truncated]`
      : body;
  }

  private safeHeaders(headers: unknown): Record<string, string> {
    const hidden = new Set([
      'authorization',
      'cookie',
      'set-cookie',
      'proxy-authorization',
    ]);
    return Object.fromEntries(
      Object.entries((headers || {}) as Record<string, unknown>)
        .filter(([key]) => !hidden.has(key.toLowerCase()))
        .map(([key, value]) => [
          key,
          Array.isArray(value) ? value.join(', ') : String(value),
        ]),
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
