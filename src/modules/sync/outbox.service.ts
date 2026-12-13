import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OutboxStatus, Prisma } from '@prisma/client';
import * as amqp from 'amqplib';
import type { Channel, ChannelModel } from 'amqplib';
import axios from 'axios';
import { PrismaService } from '../../common/prisma/prisma.service';
import { getNodeRole } from '../../config/role';
import {
  FormSubmissionSyncPayload,
  FormSyncPayload,
  LandingSyncPayload,
} from './sync.types';

type OutboxPayload =
  LandingSyncPayload | FormSyncPayload | FormSubmissionSyncPayload;

export type RabbitHealthStatus = {
  ok: boolean;
  queue: string;
  error?: string;
};

@Injectable()
export class OutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxService.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private timer: NodeJS.Timeout | null = null;
  private publishing = false;
  private connecting = false;
  private destroyed = false;
  private lastConnectError: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    const syncMode = this.config.get<string>('syncMode') || 'auto';
    if (syncMode === 'http') {
      this.logger.log(
        'Outbox: SYNC_MODE is http, skipping RabbitMQ connection',
      );
    } else {
      // Do not await connectWithRetry so that it doesn't block application startup
      this.connectWithRetry().catch((err) => this.logger.error(err));
    }
    const pollMs = this.config.get<number>('outboxPollMs') || 3000;
    this.timer = setInterval(() => {
      void this.flush();
    }, pollMs);
    this.logger.log(
      `Outbox worker started as ${getNodeRole()} (poll ${pollMs}ms)`,
    );
  }

  private async startWorker() {
    // Moved to onModuleInit to check config
  }

  async onModuleDestroy() {
    this.destroyed = true;
    if (this.timer) clearInterval(this.timer);
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      /* ignore */
    }
  }

  /** وضعیت اتصال Outbox به RabbitMQ — برای /api/health و تایید نود */
  async getRabbitStatus(): Promise<RabbitHealthStatus> {
    const queue = this.edgeQueue();
    if (!this.channel || !this.connection) {
      const error = this.connecting
        ? this.lastConnectError || 'RabbitMQ connecting…'
        : this.lastConnectError || 'RabbitMQ not connected';
      return { ok: false, queue, error };
    }
    try {
      await this.channel.checkQueue(queue);
      return { ok: true, queue };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastConnectError = message;
      return { ok: false, queue, error: message };
    }
  }

  /** تعداد لیدها/ایونت‌هایی که در Outbox این نود مانده و هنوز ارسال نشده است */
  async getPendingSubmissionsCount(): Promise<number> {
    return this.prisma.outboxEvent.count({
      where: {
        eventType: 'form.submission.sync',
        status: { in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
      },
    });
  }

  /** تعداد ایونت‌هایی که در Outbox مستر مانده‌اند و باید به Edgeها ارسال شوند */
  async getMasterPendingSyncCount(): Promise<number> {
    return this.prisma.outboxEvent.count({
      where: {
        eventType: {
          in: ['landing.sync', 'form.sync', 'setting.sync', 'product.sync'],
        },
        status: { in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
      },
    });
  }

  private async connectWithRetry(attempt = 1): Promise<void> {
    if (this.destroyed || this.connecting) return;
    this.connecting = true;
    try {
      await this.connect();
      this.connecting = false;
    } catch (err) {
      this.connecting = false;
      if (this.destroyed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.lastConnectError = message;
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
      this.logger.error(
        `RabbitMQ connect failed (attempt ${attempt}): ${message}. Retry in ${delay}ms`,
      );
      await new Promise((r) => setTimeout(r, delay));
      return this.connectWithRetry(attempt + 1);
    }
  }

  private edgeQueue() {
    return this.config.get<string>('rabbitmqQueue') || 'landing.sync';
  }

  private masterQueue() {
    return this.config.get<string>('rabbitmqMasterQueue') || 'form.submission';
  }

  private clearConnection(reason: string) {
    this.channel = null;
    this.connection = null;
    this.lastConnectError = reason;
  }

  /** timeout اتصال — مسیر بین‌الملل گاهی کند است ولی بدون سقف برای همیشه هنگ می‌کنه */
  private connectTimeoutMs() {
    const raw = process.env.RABBITMQ_CONNECT_TIMEOUT_MS;
    const n = raw ? parseInt(raw, 10) : 45_000;
    return Number.isFinite(n) && n > 0 ? n : 45_000;
  }

  private redactAmqpUrl(url: string) {
    return url.replace(/:[^:@/]+@/, ':***@');
  }

  /** heartbeat رو توی query استرینگ URL می‌ذاریم (amqplib v2 دیگه توی socketOptions قبول نمی‌کنه) */
  private withHeartbeat(url: string, heartbeat: number): string {
    try {
      const u = new URL(url);
      u.searchParams.set('heartbeat', String(heartbeat));
      return u.toString();
    } catch {
      const sep = url.includes('?') ? '&' : '?';
      return `${url}${sep}heartbeat=${heartbeat}`;
    }
  }

  /** heartbeat ثانیه — مسیر بین‌الملل با ۳۰s مدام missed heartbeats می‌خوره */
  private heartbeatSeconds() {
    const raw = process.env.RABBITMQ_HEARTBEAT;
    if (raw === '0' || raw === 'off') return 0;
    if (raw) {
      const n = parseInt(raw, 10);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    // Edge ریموت: heartbeat خیلی بلند (یا ۰=خاموش) تا لینک شل قطع نشه
    return getNodeRole() === 'EDGE' ? 600 : 60;
  }

  private async connect() {
    const url = this.config.get<string>('rabbitmqUrl')!;
    const timeoutMs = this.connectTimeoutMs();
    const heartbeat = this.heartbeatSeconds();
    const connectUrl = this.withHeartbeat(url, heartbeat);
    this.lastConnectError = `Connecting to ${this.redactAmqpUrl(connectUrl)} (timeout ${timeoutMs}ms, heartbeat ${heartbeat}s)…`;
    this.logger.log(this.lastConnectError);

    // اگه handshake وسط راه گیر کنه (TCP باز ولی AMQP فیلتر)، بدون سقف تا ابد می‌مونه
    const pending = amqp.connect(connectUrl);
    let won: 'ok' | 'timeout' | null = null;
    const connection = await Promise.race([
      pending.then((c) => {
        won = 'ok';
        return c;
      }),
      new Promise<never>((_, reject) => {
        setTimeout(() => {
          if (won === 'ok') return;
          won = 'timeout';
          void pending.then((c) => c.close()).catch(() => undefined);
          reject(
            new Error(
              `RabbitMQ connect timeout after ${timeoutMs}ms (${this.redactAmqpUrl(connectUrl)})`,
            ),
          );
        }, timeoutMs);
      }),
    ]);
    const channel = await connection.createChannel();

    connection.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err);
      this.lastConnectError = message;
      this.logger.error(`RabbitMQ connection error: ${message}`);
    });
    connection.on('close', () => {
      this.clearConnection(
        this.lastConnectError || 'RabbitMQ connection closed',
      );
      this.logger.warn('RabbitMQ connection closed — will retry');
      if (!this.destroyed) void this.connectWithRetry();
    });

    const edgeQueue = this.edgeQueue();
    const masterQueue = this.masterQueue();

    await channel.assertQueue(edgeQueue, { durable: true });
    await channel.assertQueue(masterQueue, { durable: true });
    await channel.assertExchange('landing.exchange', 'topic', {
      durable: true,
    });
    await channel.bindQueue(edgeQueue, 'landing.exchange', 'landing.sync');
    await channel.bindQueue(edgeQueue, 'landing.exchange', 'form.sync');
    await channel.bindQueue(edgeQueue, 'landing.exchange', 'product.sync');
    await channel.bindQueue(
      masterQueue,
      'landing.exchange',
      'form.submission.sync',
    );

    // صف‌های per-node رو هم assert می‌کنیم
    const nodeQueues = await this.listNodeQueues();
    for (const q of nodeQueues) {
      await channel.assertQueue(q, { durable: true });
      await channel.bindQueue(q, 'landing.exchange', 'landing.sync');
      await channel.bindQueue(q, 'landing.exchange', 'form.sync');
      await channel.bindQueue(q, 'landing.exchange', 'product.sync');
    }

    this.connection = connection;
    this.channel = channel;
    this.lastConnectError = null;

    this.logger.log(
      `Outbox connected to RabbitMQ (node queues: ${nodeQueues.length}, heartbeat ${heartbeat}s)`,
    );
  }

  /** صف‌های اختصاصی نودهای ثبت‌شده در پنل */
  private async listNodeQueues(): Promise<string[]> {
    try {
      const nodes = await this.prisma.edgeNode.findMany({
        select: { queueName: true },
      });
      return nodes.map((n) => n.queueName);
    } catch {
      // اگه مایگریشن هنوز نخورده باشه، فقط صف پیش‌فرض
      return [];
    }
  }

  /**
   * برای landing/form.sync: به همه نودها بفرست
   * اگه نودی ثبت نشده، همون صف پیش‌فرض (محلی/سازگاری)
   */
  private async queuesForEvent(
    eventType: string,
    payload?: unknown,
  ): Promise<string[]> {
    if (eventType === 'form.submission.sync') return [this.masterQueue()];

    // اگه هدف یک نود خاص باشه، فقط برای همون نود بفرست
    if (payload && typeof payload === 'object' && 'targetQueue' in payload) {
      return [(payload as any).targetQueue];
    }

    const nodeQueues = await this.listNodeQueues();
    if (nodeQueues.length > 0) return nodeQueues;
    return [this.edgeQueue()];
  }

  /** آدرس‌های HTTP مستر برای push — همون منطق sync-pull */
  private masterHttpUrls(path: string): string[] {
    const urls: string[] = [];
    const master = (this.config.get<string>('masterInternalUrl') || '').replace(
      /\/$/,
      '',
    );
    const pub = (this.config.get<string>('publicBaseUrl') || '').replace(
      /\/$/,
      '',
    );
    if (master) urls.push(`${master}${path}`);
    if (pub && pub !== master) urls.push(`${pub}${path}`);
    return urls;
  }

  /** ارسال سابمیشن به مستر از راه HTTP — وقتی AMQP روی مسیر بین‌الملل قطعه */
  private async pushSubmissionViaHttp(
    payload: FormSubmissionSyncPayload,
  ): Promise<void> {
    const urls = this.masterHttpUrls('/api/internal/sync/submissions');
    if (!urls.length) {
      throw new Error('MASTER_INTERNAL_URL / PUBLIC_BASE_URL not set');
    }
    const token = this.config.get<string>('syncHttpToken') || '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    let lastErr: unknown;
    for (const url of urls) {
      try {
        const { data } = await axios.post<{ ok?: boolean }>(url, payload, {
          headers,
          timeout: 15_000,
          validateStatus: (s: number) => s >= 200 && s < 300,
        });
        if (data?.ok !== true) {
          throw new Error(`Unexpected response from ${url}`);
        }
        return;
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`HTTP submission push failed (${url}): ${message}`);
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('HTTP submission push failed on all URLs');
  }

  private async pushSubmissionsBatchViaHttp(
    payloads: FormSubmissionSyncPayload[],
  ): Promise<{ results: { idempotencyKey: string; status: string }[] }> {
    const urls = this.masterHttpUrls('/api/internal/sync/submissions/batch');
    if (!urls.length) {
      throw new Error('MASTER_INTERNAL_URL / PUBLIC_BASE_URL not set');
    }
    const token = this.config.get<string>('syncHttpToken') || '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    let lastErr: unknown;
    for (const url of urls) {
      try {
        const { data } = await axios.post<{ ok?: boolean; results?: any[] }>(
          url,
          { items: payloads },
          {
            headers,
            timeout: 15_000,
            validateStatus: (s: number) => s >= 200 && s < 300,
          },
        );
        if (data?.ok !== true || !data.results) {
          throw new Error(`Unexpected response from ${url}`);
        }
        return { results: data.results };
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `HTTP submission batch push failed (${url}): ${message}`,
        );
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('HTTP submission batch push failed on all URLs');
  }

  private submissionPayload(event: {
    payload: Prisma.JsonValue;
    idempotencyKey: string;
  }): FormSubmissionSyncPayload {
    // Older Edge versions gave the outbox row and the wire payload different keys.
    return {
      ...(event.payload as unknown as FormSubmissionSyncPayload),
      idempotencyKey: event.idempotencyKey,
    };
  }

  async flush() {
    if (this.publishing) return;
    this.publishing = true;
    try {
      const maxAttempts = this.config.get<number>('outboxMaxAttempts') || 10;
      const role = getNodeRole();
      const syncMode = this.config.get<string>('syncMode') || 'auto';

      // هر نقش فقط eventهای مربوط به خودش رو publish می‌کنه
      const eventTypes =
        role === 'MASTER'
          ? [
              'landing.sync',
              'form.sync',
              'setting.sync',
              'landing.delete',
              'product.sync',
            ]
          : ['form.submission.sync'];

      const batch = await this.prisma.outboxEvent.findMany({
        where: {
          eventType: { in: eventTypes },
          status: { in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
          attempts: { lt: maxAttempts },
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
      });
      if (!batch.length) return;

      // کانال نداریم؟ وصل شدن رو بیرون از حلقه شروع کن (بدون await — flush معطل نمونه)
      if (
        syncMode !== 'http' &&
        !this.channel &&
        !this.connecting &&
        !this.destroyed
      ) {
        void this.connectWithRetry();
      }

      if (syncMode === 'http' && role !== 'MASTER') {
        // Edge in HTTP mode: batch submissions
        const submissionEvents = batch.filter(
          (e) => e.eventType === 'form.submission.sync',
        );
        if (submissionEvents.length > 0) {
          try {
            const payloads = submissionEvents.map((e) =>
              this.submissionPayload(e),
            );
            const { results } =
              await this.pushSubmissionsBatchViaHttp(payloads);

            for (const res of results) {
              const event = submissionEvents.find(
                (e) => e.idempotencyKey === res.idempotencyKey,
              );
              if (event) {
                if (res.status === 'accepted' || res.status === 'duplicate') {
                  await this.prisma.outboxEvent.update({
                    where: { id: event.id },
                    data: {
                      status: OutboxStatus.SENT,
                      attempts: { increment: 1 },
                      lastError: null,
                    },
                  });
                } else {
                  await this.prisma.outboxEvent.update({
                    where: { id: event.id },
                    data: {
                      status: OutboxStatus.FAILED,
                      attempts: { increment: 1 },
                      lastError: 'Master returned failed status',
                    },
                  });
                }
              }
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.error(`Outbox batch push failed: ${message}`);
            for (const event of submissionEvents) {
              await this.prisma.outboxEvent.update({
                where: { id: event.id },
                data: {
                  status: OutboxStatus.FAILED,
                  attempts: { increment: 1 },
                  lastError: message,
                },
              });
            }
          }
        }
        // Skip to next iteration since we handled all HTTP mode edge submissions
        return;
      }

      for (const event of batch) {
        try {
          const payload =
            event.eventType === 'form.submission.sync'
              ? this.submissionPayload(event)
              : (event.payload as unknown as OutboxPayload);

          if (syncMode !== 'http' && this.channel) {
            // مسیر اصلی: AMQP
            const queues = await this.queuesForEvent(event.eventType, payload);
            const nestMessage = {
              pattern: event.eventType,
              data: payload,
            };
            const body = Buffer.from(JSON.stringify(nestMessage));

            for (const queue of queues) {
              await this.channel.assertQueue(queue, { durable: true });
              const ok = this.channel.sendToQueue(queue, body, {
                persistent: true,
                contentType: 'application/json',
                messageId: event.idempotencyKey,
                headers: { eventType: event.eventType },
              });
              if (!ok) {
                throw new Error(`RabbitMQ publish buffer full (${queue})`);
              }
            }
            this.logger.log(
              `Outbox sent via AMQP: ${event.idempotencyKey} → [${queues.join(', ')}]`,
            );
          } else if (
            role !== 'MASTER' &&
            event.eventType === 'form.submission.sync'
          ) {
            // مسیر جایگزین: سابمیشن Edge با HTTP بره مستر
            await this.pushSubmissionViaHttp(
              payload as FormSubmissionSyncPayload,
            );
            this.logger.log(
              `Outbox sent via HTTP push: ${event.idempotencyKey}`,
            );
          } else if (syncMode === 'http' && role === 'MASTER') {
            // در حالت HTTP، مستر نیازی به ارسال نداره چون Edge خودش پول میکنه
            // ایونت رو به عنوان SENT مارک میکنیم
            this.logger.log(
              `Outbox marked as SENT in HTTP mode: ${event.idempotencyKey}`,
            );
          } else {
            // نه کانال نه مسیر HTTP — بدون سوزوندن attempts بذار برای دور بعد
            continue;
          }

          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: OutboxStatus.SENT,
              attempts: { increment: 1 },
              lastError: null,
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.error(`Outbox publish failed: ${message}`);
          await this.prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
              status: OutboxStatus.FAILED,
              attempts: { increment: 1 },
              lastError: message,
            },
          });
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    } catch (err) {
      // نذاریم exception از flush بیرون بره (unhandled rejection = کرش پروسس)
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Outbox flush failed: ${message}`);
    } finally {
      this.publishing = false;
    }
  }

  async enqueueLanding(payload: LandingSyncPayload) {
    return this.prisma.outboxEvent.create({
      data: {
        eventType: 'landing.sync',
        idempotencyKey: payload.idempotencyKey,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async enqueueFormSync(payload: FormSyncPayload) {
    return this.prisma.outboxEvent.create({
      data: {
        eventType: 'form.sync',
        idempotencyKey: payload.idempotencyKey,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async enqueueFormSubmission(payload: FormSubmissionSyncPayload) {
    return this.prisma.outboxEvent.create({
      data: {
        eventType: 'form.submission.sync',
        idempotencyKey: payload.idempotencyKey,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async enqueueSettingSync(payload: { key: string; value: string }) {
    return this.prisma.outboxEvent.create({
      data: {
        eventType: 'setting.sync',
        idempotencyKey: `setting:${payload.key}:${Date.now()}`,
        payload: payload,
      },
    });
  }
}
