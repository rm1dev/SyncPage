import { BadRequestException } from '@nestjs/common';
import { registerDecorator } from 'class-validator';

export type WebhookMethod = 'GET' | 'POST' | 'PUT';

export function webhookMethod(value: unknown = 'POST'): WebhookMethod {
  if (value !== 'GET' && value !== 'POST' && value !== 'PUT') {
    throw new BadRequestException('Invalid webhook method');
  }
  return value;
}

export function webhookHeaders(value: unknown): Record<string, string> {
  const invalid = () => new BadRequestException('Invalid webhook headers');
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalid();
  const entries = Object.entries(value);
  if (entries.length > 32) throw invalid();
  const forbidden = new Set([
    'host',
    'content-length',
    'transfer-encoding',
    'connection',
    'keep-alive',
    'te',
    'trailer',
    'upgrade',
    'proxy-authorization',
    'proxy-connection',
  ]);
  const seen = new Set<string>();
  for (const [name, content] of entries) {
    const lower = name.toLowerCase();
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name) ||
      forbidden.has(lower) ||
      seen.has(lower) ||
      typeof content !== 'string' ||
      content.length > 4096 ||
      /[\x00-\x08\x0a-\x1f\x7f]/.test(content)
    )
      throw invalid();
    seen.add(lower);
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 16384) throw invalid();
  return Object.fromEntries(entries) as Record<string, string>;
}

export function IsWebhookHeaders() {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isWebhookHeaders',
      target: target.constructor,
      propertyName,
      options: { message: 'Invalid webhook headers' },
      validator: {
        validate(value: unknown) {
          try {
            webhookHeaders(value);
            return true;
          } catch {
            return false;
          }
        },
      },
    });
}

export function safeForm<
  T extends { webhookHeaders?: unknown; abandonedWebhookHeaders?: unknown },
>(form: T) {
  const {
    webhookHeaders: headers,
    abandonedWebhookHeaders: abandonedHeaders,
    ...safe
  } = form;
  const webhookHeaderNames =
    headers && typeof headers === 'object' && !Array.isArray(headers)
      ? Object.keys(headers)
      : [];
  const abandonedWebhookHeaderNames =
    abandonedHeaders &&
    typeof abandonedHeaders === 'object' &&
    !Array.isArray(abandonedHeaders)
      ? Object.keys(abandonedHeaders)
      : [];
  return {
    ...safe,
    webhookHeaderNames,
    hasWebhookHeaders: webhookHeaderNames.length > 0,
    abandonedWebhookHeaderNames,
    hasAbandonedWebhookHeaders: abandonedWebhookHeaderNames.length > 0,
  };
}

export function safeProfile<T extends { webhookHeaders?: unknown }>(
  profile: T,
) {
  const { webhookHeaders: headers, ...safe } = profile;
  const webhookHeaderNames =
    headers && typeof headers === 'object' && !Array.isArray(headers)
      ? Object.keys(headers)
      : [];
  return {
    ...safe,
    webhookHeaderNames,
    hasWebhookHeaders: webhookHeaderNames.length > 0,
  };
}

export function webhookBodyTemplate(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new BadRequestException('قالب بدنه وب‌هوک معتبر نیست');
  }
  if (Buffer.byteLength(value, 'utf8') > 65536) {
    throw new BadRequestException(
      'حجم قالب بدنه وب‌هوک بیش از حد مجاز است (حداکثر ۶۴ کیلوبایت)',
    );
  }
  return value.trim() ? value : null;
}

export function isJsonContentType(
  headers?: Record<string, string> | null,
): boolean {
  if (!headers) return true;
  const contentTypeEntry = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === 'content-type',
  );
  if (!contentTypeEntry || !contentTypeEntry[1].trim()) return true;
  return contentTypeEntry[1].toLowerCase().includes('json');
}

export function adminWebhookHeaders(
  raw: string | undefined,
  stored: unknown = {},
) {
  if (raw === undefined) return undefined;
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    throw new BadRequestException('Invalid webhook headers');
  }
  if (!Array.isArray(rows) || rows.length > 32)
    throw new BadRequestException('Invalid webhook headers');
  const previous = webhookHeaders(stored || {});
  const entries: [string, string][] = [];
  for (const row of rows) {
    if (!row || typeof row.name !== 'string' || typeof row.value !== 'string') {
      throw new BadRequestException('Invalid webhook headers');
    }
    if (!row.name && !row.value) continue;
    const existing = Object.keys(previous).find(
      (key) => key.toLowerCase() === row.name.toLowerCase(),
    );
    entries.push([
      row.name,
      row.value === '' && existing ? previous[existing] : row.value,
    ]);
  }
  if (
    new Set(entries.map(([key]) => key.toLowerCase())).size !== entries.length
  ) {
    throw new BadRequestException('Invalid webhook headers');
  }
  return webhookHeaders(Object.fromEntries(entries));
}
