import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isMaster } from '../../config/role';

/** کلیدهای SystemSetting مربوط به سینک استان/شهر */
export const GEO_KEYS = {
  URL: 'GEO_SOURCE_URL',
  TOKEN: 'GEO_SOURCE_TOKEN',
  DATA: 'PROVINCES_CITIES_DATA',
  SYNCED_AT: 'PROVINCES_CITIES_SYNCED_AT',
} as const;

const DEFAULT_SOURCE_URL =
  'https://bc.ariyapanel.com/provinces/fetch/full.json';

export interface GeoConfig {
  url: string;
  token: string;
}

export interface GeoSyncResult {
  ok: boolean;
  provinces?: number;
  cities?: number;
  syncedAt?: string;
  error?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class GeoService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GeoService.name);
  private timer: NodeJS.Timeout | null = null;
  private syncing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    // فقط Master از منبع بیرونی واکشی می‌کند؛ Edge داده را از سینک می‌گیرد.
    if (!isMaster()) return;

    if (process.env.GEO_SYNC_ENABLED === '0') {
      this.logger.log('Geo sync disabled (GEO_SYNC_ENABLED=0)');
      return;
    }

    // سینک اولیه در بوت (فقط اگر داده قدیمی/خالی باشد)
    void this.syncIfStale().catch((err) =>
      this.logger.warn(`Geo initial sync skipped: ${this.errMsg(err)}`),
    );

    // سینک روزانه
    this.timer = setInterval(() => {
      void this.syncNow('daily').catch((err) =>
        this.logger.warn(`Geo daily sync failed: ${this.errMsg(err)}`),
      );
    }, DAY_MS);
    this.logger.log('Geo daily sync scheduler started (every 24h)');
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async getConfig(): Promise<GeoConfig> {
    const rows = await this.prisma.systemSetting.findMany({
      where: {
        key: { in: [GEO_KEYS.URL, GEO_KEYS.TOKEN] },
      },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));
    return {
      url:
        map.get(GEO_KEYS.URL) ||
        process.env.GEO_SOURCE_URL ||
        DEFAULT_SOURCE_URL,
      // مقدار خالی ذخیره‌شده نباید env را سایه بیندازد
      token: map.get(GEO_KEYS.TOKEN) || process.env.GEO_SOURCE_TOKEN || '',
    };
  }

  async setConfig(input: Partial<GeoConfig>): Promise<void> {
    const entries: Array<[string, string]> = [];
    if (typeof input.url === 'string') {
      entries.push([GEO_KEYS.URL, input.url.trim()]);
    }
    if (typeof input.token === 'string') {
      entries.push([GEO_KEYS.TOKEN, input.token.trim()]);
    }

    for (const [key, value] of entries) {
      await this.prisma.systemSetting.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
      await this.enqueueSettingSync(key, value);
    }
  }

  /** داده خام JSON ذخیره‌شده (رشته) یا null */
  async getDataRaw(): Promise<string | null> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: GEO_KEYS.DATA },
    });
    return row?.value || null;
  }

  async getLastSyncedAt(): Promise<Date | null> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: GEO_KEYS.SYNCED_AT },
    });
    if (!row?.value) return null;
    const d = new Date(row.value);
    return isNaN(d.getTime()) ? null : d;
  }

  /** سینک فقط اگر داده وجود ندارد یا قدیمی‌تر از ۲۴ ساعت است */
  async syncIfStale(): Promise<GeoSyncResult | null> {
    const last = await this.getLastSyncedAt();
    const hasData = (await this.getDataRaw()) !== null;
    if (hasData && last && Date.now() - last.getTime() < DAY_MS) {
      return null;
    }
    return this.syncNow('stale');
  }

  /** واکشی از منبع و ذخیره در SystemSetting */
  async syncNow(reason: string = 'manual'): Promise<GeoSyncResult> {
    if (this.syncing) {
      throw new Error(
        'سینک استان/شهر در حال اجراست؛ لطفاً چند لحظه بعد تلاش کنید.',
      );
    }
    this.syncing = true;
    try {
      const cfg = await this.getConfig();
      if (!cfg.url) {
        throw new Error('آدرس منبع استان/شهر تنظیم نشده است.');
      }

      const headers: Record<string, string> = {
        Accept: '*/*',
        'Accept-Encoding': 'gzip, deflate, br',
        'Content-Type': 'application/json',
      };
      if (cfg.token) headers['X-User-Token'] = cfg.token;

      const res = await axios.get<string>(cfg.url, {
        headers,
        timeout: 30000,
        responseType: 'text',
        transformResponse: [(d: string) => d],
      });

      const raw = typeof res.data === 'string' ? res.data : String(res.data);

      let parsed: { list?: unknown[] };
      try {
        parsed = JSON.parse(raw) as { list?: unknown[] };
      } catch {
        throw new Error('پاسخ منبع JSON معتبر نبود.');
      }
      if (!parsed || !Array.isArray(parsed.list)) {
        throw new Error('ساختار پاسخ منبع نامعتبر است (فیلد list یافت نشد).');
      }

      const cities = parsed.list.reduce<number>((sum, p) => {
        const item = p as { cities?: unknown[] };
        return sum + (Array.isArray(item.cities) ? item.cities.length : 0);
      }, 0);

      const syncedAt = new Date().toISOString();

      await this.prisma.systemSetting.upsert({
        where: { key: GEO_KEYS.DATA },
        create: { key: GEO_KEYS.DATA, value: raw },
        update: { value: raw },
      });
      await this.prisma.systemSetting.upsert({
        where: { key: GEO_KEYS.SYNCED_AT },
        create: { key: GEO_KEYS.SYNCED_AT, value: syncedAt },
        update: { value: syncedAt },
      });

      // انتشار به Edgeها از طریق سینک تنظیمات (AMQP + HTTP manifest)
      await this.enqueueSettingSync(GEO_KEYS.DATA, raw);
      await this.enqueueSettingSync(GEO_KEYS.SYNCED_AT, syncedAt);

      this.logger.log(
        `Geo synced (${reason}): ${parsed.list.length} provinces, ${cities} cities`,
      );
      return {
        ok: true,
        provinces: parsed.list.length,
        cities,
        syncedAt,
      };
    } catch (err) {
      const message = this.errMsg(err);
      this.logger.warn(`Geo sync failed (${reason}): ${message}`);
      return { ok: false, error: message };
    } finally {
      this.syncing = false;
    }
  }

  /** درج رکورد outbox برای همگام‌سازی این تنظیم با Edgeها (فقط Master) */
  private async enqueueSettingSync(key: string, value: string): Promise<void> {
    if (!isMaster()) return;
    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventType: 'setting.sync',
          idempotencyKey: `setting:${key}:${Date.now()}`,
          payload: { key, value },
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to enqueue setting sync for ${key}: ${this.errMsg(err)}`,
      );
    }
  }
}
