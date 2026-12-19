import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isMaster } from '../../config/role';
import {
  DEFAULT_ABANDONED_CART_CUTOFF_TIME,
  DEFAULT_ABANDONED_CART_TIMEZONE,
  getCutoffWindow,
  getLatestPassedCutoff,
  listPendingCutoffs,
  parseCutoffTime,
} from './abandoned-cart-schedule';
import { extractPhoneFromPayload } from './phone.util';
import { WebhookService } from './webhook.service';

export const LAST_CUTOFF_SETTING_KEY = 'ABANDONED_CART_LAST_CUTOFF';
const SCHEDULER_INTERVAL_MS = 30_000;
const MAX_CATCHUP_DAYS = 7;

interface CandidateEntry {
  submissionId: string;
  formId: string;
  productId: string;
  canonicalPhone: string;
  richness: number;
  createdAt: Date;
}

@Injectable()
export class AbandonedCartService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AbandonedCartService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly webhook: WebhookService,
  ) {}

  onModuleInit() {
    if (!isMaster()) return;
    if (process.env.ABANDONED_CART_SCHEDULER_ENABLED === '0') {
      this.logger.log(
        'Abandoned cart scheduler disabled (ABANDONED_CART_SCHEDULER_ENABLED=0)',
      );
      return;
    }

    const { timeZone, cutoffTime } = this.scheduleConfig();
    this.logger.log(
      `Abandoned cart scheduler started (${cutoffTime} ${timeZone})`,
    );

    void this.tick();
    this.timer = setInterval(() => void this.tick(), SCHEDULER_INTERVAL_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private scheduleConfig() {
    const timeZone =
      this.config.get<string>('abandonedCartTimezone') ||
      DEFAULT_ABANDONED_CART_TIMEZONE;
    const cutoffTime =
      this.config.get<string>('abandonedCartCutoffTime') ||
      DEFAULT_ABANDONED_CART_CUTOFF_TIME;
    const graceRaw = this.config.get<number>('abandonedCartGraceMs');
    const graceMs =
      typeof graceRaw === 'number' && Number.isFinite(graceRaw) && graceRaw >= 0
        ? graceRaw
        : 30_000;
    const { hour, minute } = parseCutoffTime(cutoffTime);
    return { timeZone, cutoffTime, hour, minute, graceMs };
  }

  async tick(now = new Date()): Promise<{ processed: string[] }> {
    if (this.running) return { processed: [] };
    this.running = true;
    const processed: string[] = [];

    try {
      const { timeZone, hour, minute, graceMs } = this.scheduleConfig();
      const latest = getLatestPassedCutoff(
        now,
        timeZone,
        hour,
        minute,
        graceMs,
      );

      const setting = await this.prisma.systemSetting.findUnique({
        where: { key: LAST_CUTOFF_SETTING_KEY },
      });

      if (!setting?.value) {
        await this.prisma.systemSetting.upsert({
          where: { key: LAST_CUTOFF_SETTING_KEY },
          create: { key: LAST_CUTOFF_SETTING_KEY, value: latest.cutoffKey },
          update: { value: latest.cutoffKey },
        });
        this.logger.log(
          `Initialized ${LAST_CUTOFF_SETTING_KEY} to ${latest.cutoffKey}`,
        );
        return { processed };
      }

      const pendingKeys = listPendingCutoffs(
        setting.value,
        latest.cutoffKey,
        MAX_CATCHUP_DAYS,
      );
      for (const cutoffKey of pendingKeys) {
        const ran = await this.processCutoff(cutoffKey);
        if (ran) processed.push(cutoffKey);
      }
      return { processed };
    } catch (error) {
      this.logger.error('Abandoned cart scheduler tick failed', error);
      return { processed };
    } finally {
      this.running = false;
    }
  }

  private countPayloadRichness(payload: Record<string, unknown>): number {
    let count = 0;
    for (const [key, value] of Object.entries(payload)) {
      if (
        key === 'productId' ||
        key === 'quantity' ||
        key.startsWith('utm_') ||
        key.startsWith('sp_utm_')
      ) {
        continue;
      }
      if (value === undefined || value === null) continue;
      if (typeof value === 'string' && value.trim() === '') continue;
      count++;
    }
    return count;
  }

  async processCutoff(cutoffKey: string): Promise<boolean> {
    const { timeZone, hour, minute } = this.scheduleConfig();
    const { windowStart, windowEnd } = getCutoffWindow(
      cutoffKey,
      timeZone,
      hour,
      minute,
    );

    const enqueuedCount = await this.prisma.$transaction(async (tx) => {
      const [lockRow] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended('abandoned-cart-scheduler', 0)) AS locked
      `;
      if (!lockRow?.locked) {
        return -1;
      }

      const existingSetting = await tx.systemSetting.findUnique({
        where: { key: LAST_CUTOFF_SETTING_KEY },
      });
      if (existingSetting?.value && existingSetting.value >= cutoffKey) {
        return -1;
      }

      const eligibleForms = await tx.form.findMany({
        where: {
          paymentEnabled: true,
          abandonedCartEnabled: true,
          abandonedWebhookUrl: { not: null },
        },
        select: { id: true },
      });

      const formIds = eligibleForms.map((f) => f.id);
      let count = 0;

      if (formIds.length > 0) {
        const submissions = await tx.formSubmission.findMany({
          where: {
            formId: { in: formIds },
            createdAt: { gte: windowStart, lt: windowEnd },
            NOT: { payment: { is: { status: 'COMPLETED' } } },
          },
          include: {
            form: {
              select: {
                id: true,
                otpField: true,
                body: true,
                abandonedWebhookUrl: true,
                formProducts: { select: { productId: true } },
              },
            },
            payment: {
              select: {
                id: true,
                productId: true,
                status: true,
              },
            },
          },
        });

        const candidates: CandidateEntry[] = [];
        const productIds = new Set<string>();

        for (const sub of submissions) {
          if (!sub.form.abandonedWebhookUrl?.trim()) continue;
          const payload =
            sub.payload &&
            typeof sub.payload === 'object' &&
            !Array.isArray(sub.payload)
              ? (sub.payload as Record<string, unknown>)
              : {};
          const extractedPhone = extractPhoneFromPayload(sub.form, payload);
          if (!extractedPhone?.canonical) continue;

          const payloadProductId =
            typeof payload.productId === 'string' && payload.productId.trim()
              ? payload.productId.trim()
              : null;
          const productId =
            sub.payment?.productId ||
            payloadProductId ||
            (sub.form.formProducts.length === 1
              ? sub.form.formProducts[0].productId
              : null);
          if (!productId) continue;

          productIds.add(productId);
          candidates.push({
            submissionId: sub.id,
            formId: sub.formId,
            productId,
            canonicalPhone: extractedPhone.canonical,
            richness: this.countPayloadRichness(payload),
            createdAt: sub.createdAt,
          });
        }

        const paidKeys = new Set<string>();
        if (productIds.size > 0) {
          const completedPayments = await tx.payment.findMany({
            where: {
              status: 'COMPLETED',
              productId: { in: [...productIds] },
              OR: [
                { createdAt: { gte: windowStart } },
                { verifiedAt: { gte: windowStart } },
                { settledAt: { gte: windowStart } },
              ],
            },
            select: {
              productId: true,
              form: { select: { otpField: true, body: true } },
              submission: { select: { payload: true } },
            },
          });

          for (const paid of completedPayments) {
            const paidPayload =
              paid.submission.payload &&
              typeof paid.submission.payload === 'object' &&
              !Array.isArray(paid.submission.payload)
                ? (paid.submission.payload as Record<string, unknown>)
                : {};
            const extracted = extractPhoneFromPayload(paid.form, paidPayload);
            if (extracted?.canonical) {
              paidKeys.add(`${paid.productId}::${extracted.canonical}`);
            }
          }
        }

        const winners = new Map<string, CandidateEntry>();
        for (const candidate of candidates) {
          const key = `${candidate.productId}::${candidate.canonicalPhone}`;
          if (paidKeys.has(key)) continue;

          const current = winners.get(key);
          if (
            !current ||
            candidate.richness > current.richness ||
            (candidate.richness === current.richness &&
              candidate.createdAt.getTime() > current.createdAt.getTime())
          ) {
            winners.set(key, candidate);
          }
        }

        for (const winner of winners.values()) {
          await this.webhook.enqueueAbandonedWebhook(tx, {
            submissionId: winner.submissionId,
            formId: winner.formId,
            productId: winner.productId,
            phone: winner.canonicalPhone,
            cutoffKey,
            windowStart: windowStart.toISOString(),
            windowEnd: windowEnd.toISOString(),
          });
          await tx.formSubmission.updateMany({
            where: {
              id: winner.submissionId,
              abandonedWebhookStatus: null,
            },
            data: {
              abandonedWebhookStatus: 'PENDING',
              abandonedWebhookWindow: cutoffKey,
            },
          });
          count++;
        }
      }

      await tx.systemSetting.upsert({
        where: { key: LAST_CUTOFF_SETTING_KEY },
        create: { key: LAST_CUTOFF_SETTING_KEY, value: cutoffKey },
        update: { value: cutoffKey },
      });

      return count;
    });

    if (enqueuedCount < 0) {
      return false;
    }

    if (enqueuedCount > 0) {
      this.logger.log(
        `Enqueued ${enqueuedCount} abandoned cart webhook(s) for cutoff ${cutoffKey}`,
      );
      this.webhook.triggerAbandonedWebhookFlush();
    } else {
      this.logger.log(
        `Processed abandoned cart cutoff ${cutoffKey}: 0 eligible carts`,
      );
    }

    return true;
  }
}
