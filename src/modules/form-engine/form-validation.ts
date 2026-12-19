import { BadRequestException } from '@nestjs/common';
import {
  webhookHeaders,
  webhookMethod,
  isJsonContentType,
} from './webhook-config';
import {
  createValidationDummyContext,
  extractTemplateVariables,
  normalizeDigits,
  PAYMENT_WEBHOOK_VARIABLES,
  renderWebhookUrl,
  SKU_REQUIRED_WEBHOOK_VARIABLES,
  SYSTEM_WEBHOOK_VARIABLES,
  validateJsonBodyTemplate,
} from './webhook-template';
import { hasFormPhoneField } from './phone.util';

export const ALLOWED_FIELD_TYPES = new Set([
  'text',
  'email',
  'tel',
  'number',
  'textarea',
  'select',
  'checkbox',
  'date',
  'url',
  'password',
  'hidden',
]);

export interface FormFieldDef {
  name: string;
  type?: string;
  label?: string;
  required?: boolean;
  options?: unknown[];
  minLength?: number | string | null;
  maxLength?: number | string | null;
  min?: number | string | null;
  max?: number | string | null;
  pattern?: string | null;
  placeholder?: string | null;
  defaultValue?: string | number | boolean | null;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n =
    typeof value === 'number'
      ? value
      : Number(normalizeDigits(String(value).trim()));
  return Number.isFinite(n) ? n : undefined;
}

function validateWebhookConfig(
  label: string,
  input: {
    url?: string | null;
    method?: string;
    headers?: unknown;
    bodyTemplate?: string | null;
    paymentEnabled?: boolean;
    attachedProducts: Array<{ id: string; sku: string | null }>;
    fieldNamesLower: Set<string>;
  },
): void {
  const method = webhookMethod(input.method);
  const headers = webhookHeaders(input.headers ?? {});
  const isJson = isJsonContentType(headers);

  if (input.url && input.url.trim()) {
    const renderedUrl = renderWebhookUrl(
      input.url.trim(),
      createValidationDummyContext(),
    );
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(renderedUrl);
    } catch {
      throw new BadRequestException(
        `آدرس ${label} نامعتبر است (باید با http:// یا https:// شروع شود)`,
      );
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new BadRequestException(
        `پروتکل آدرس ${label} باید http یا https باشد`,
      );
    }
  }

  if (input.bodyTemplate?.trim() && method !== 'GET' && isJson) {
    validateJsonBodyTemplate(input.bodyTemplate);
  }

  const referencedVars = new Set<string>();
  if (input.url) {
    for (const v of extractTemplateVariables(input.url)) {
      referencedVars.add(v);
    }
  }
  for (const val of Object.values(headers)) {
    for (const v of extractTemplateVariables(val)) {
      referencedVars.add(v);
    }
  }
  if (method !== 'GET' && input.bodyTemplate) {
    for (const v of extractTemplateVariables(input.bodyTemplate)) {
      referencedVars.add(v);
    }
  }

  const missingFields: string[] = [];
  for (const rawVar of referencedVars) {
    const lower = rawVar.toLowerCase();
    if (SYSTEM_WEBHOOK_VARIABLES.has(lower)) continue;
    if (lower.startsWith('utm_') || lower.startsWith('sp_utm_')) continue;

    if (PAYMENT_WEBHOOK_VARIABLES.has(lower)) {
      if (lower === 'quantity') {
        if (!input.paymentEnabled && !input.fieldNamesLower.has('quantity')) {
          missingFields.push(rawVar);
        }
        continue;
      }
      if (!input.paymentEnabled) {
        throw new BadRequestException(
          `در ${label} از متغیر پرداخت «${rawVar}» استفاده شده اما پرداخت آنلاین فرم غیرفعال است.`,
        );
      }
      if (
        SKU_REQUIRED_WEBHOOK_VARIABLES.has(lower) &&
        input.attachedProducts.some((p) => !p.sku?.trim())
      ) {
        throw new BadRequestException(
          `در قالب ${label} از کد محصول (SKU) استفاده شده، اما برای یکی از محصولات انتخاب‌شده SKU تعیین نشده است.`,
        );
      }
      continue;
    }

    if (!input.fieldNamesLower.has(lower)) {
      missingFields.push(rawVar);
    }
  }

  if (missingFields.length > 0) {
    throw new BadRequestException(
      `فیلدهای زیر در ${label} استفاده شده‌اند اما در بخش «فیلدها»ی فرم تعریف نشده‌اند: ${[...new Set(missingFields)].join('، ')}`,
    );
  }
}

export function validateFormDefinition(input: {
  body: unknown;
  otpField?: string | null;
  paymentEnabled?: boolean;
  productIds?: string[];
  attachedProduct?: { id: string; sku: string | null } | null;
  attachedProducts?: Array<{ id: string; sku: string | null }>;
  webhookUrl?: string | null;
  webhookMethod?: string;
  webhookHeaders?: unknown;
  webhookBodyTemplate?: string | null;
  abandonedCartEnabled?: boolean;
  abandonedWebhookUrl?: string | null;
  abandonedWebhookMethod?: string;
  abandonedWebhookHeaders?: unknown;
  abandonedWebhookBodyTemplate?: string | null;
}): void {
  if (!Array.isArray(input.body)) {
    throw new BadRequestException(
      'ساختار فیلدهای فرم باید آرایه‌ای معتبر باشد',
    );
  }

  const fieldNamesLower = new Set<string>();
  for (let idx = 0; idx < input.body.length; idx++) {
    const raw = input.body[idx];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException(`تعریف فیلد ردیف ${idx + 1} نامعتبر است`);
    }
    const field = raw as Record<string, unknown>;
    const name = typeof field.name === 'string' ? field.name.trim() : '';
    if (!name || !/^[A-Za-z0-9_.-]{1,64}$/.test(name)) {
      throw new BadRequestException(
        `نام فیلد ردیف ${idx + 1} نامعتبر است (فقط حروف انگلیسی، عدد و _.- مجاز است)`,
      );
    }
    const lowerName = name.toLowerCase();
    if (fieldNamesLower.has(lowerName)) {
      throw new BadRequestException(`نام فیلد «${name}» تکراری است`);
    }
    fieldNamesLower.add(lowerName);

    const type =
      typeof field.type === 'string' ? field.type.toLowerCase() : 'text';
    if (!ALLOWED_FIELD_TYPES.has(type)) {
      throw new BadRequestException(
        `نوع فیلد «${type}» برای فیلد «${name}» پشتیبانی نمی‌شود`,
      );
    }

    if (typeof field.pattern === 'string' && field.pattern.trim() !== '') {
      try {
        new RegExp(field.pattern);
      } catch {
        throw new BadRequestException(
          `الگوی اعتبارسنجی (Regex) فیلد «${name}» نامعتبر است`,
        );
      }
    }

    const minLength = optionalFiniteNumber(field.minLength);
    const maxLength = optionalFiniteNumber(field.maxLength);
    if (
      (field.minLength !== undefined &&
        field.minLength !== null &&
        field.minLength !== '' &&
        (minLength === undefined ||
          minLength < 0 ||
          !Number.isInteger(minLength))) ||
      (field.maxLength !== undefined &&
        field.maxLength !== null &&
        field.maxLength !== '' &&
        (maxLength === undefined ||
          maxLength < 0 ||
          !Number.isInteger(maxLength)))
    ) {
      throw new BadRequestException(
        `محدوده طول فیلد «${name}» باید عدد صحیح نامنفی باشد`,
      );
    }
    if (
      minLength !== undefined &&
      maxLength !== undefined &&
      minLength > maxLength
    ) {
      throw new BadRequestException(
        `حداقل طول فیلد «${name}» نمی‌تواند از حداکثر طول بیشتر باشد`,
      );
    }

    const min = optionalFiniteNumber(field.min);
    const max = optionalFiniteNumber(field.max);
    if (
      (field.min !== undefined &&
        field.min !== null &&
        field.min !== '' &&
        min === undefined) ||
      (field.max !== undefined &&
        field.max !== null &&
        field.max !== '' &&
        max === undefined)
    ) {
      throw new BadRequestException(`محدوده عددی فیلد «${name}» معتبر نیست`);
    }
    if (min !== undefined && max !== undefined && min > max) {
      throw new BadRequestException(
        `حداقل مقدار فیلد «${name}» نمی‌تواند از حداکثر مقدار بیشتر باشد`,
      );
    }
  }

  const productIds = [...new Set(input.productIds || [])];
  const attachedProducts =
    input.attachedProducts ??
    (input.attachedProduct ? [input.attachedProduct] : []);

  if (input.paymentEnabled) {
    if (productIds.length === 0) {
      throw new BadRequestException(
        'برای فرم دارای پرداخت آنلاین، انتخاب حداقل یک محصول الزامی است',
      );
    }
    const foundIds = new Set(attachedProducts.map((p) => p.id));
    if (productIds.some((id) => !foundIds.has(id))) {
      throw new BadRequestException('محصول انتخاب‌شده یافت نشد');
    }
  }

  validateWebhookConfig('وب‌هوک', {
    url: input.webhookUrl,
    method: input.webhookMethod,
    headers: input.webhookHeaders,
    bodyTemplate: input.webhookBodyTemplate,
    paymentEnabled: input.paymentEnabled,
    attachedProducts,
    fieldNamesLower,
  });

  if (input.paymentEnabled && input.abandonedCartEnabled) {
    if (!input.abandonedWebhookUrl?.trim()) {
      throw new BadRequestException(
        'برای فعال‌سازی وب‌هوک سبد خرید رهاشده، وارد کردن آدرس وب‌هوک یا انتخاب قالب اتصال الزامی است',
      );
    }
    if (!hasFormPhoneField({ otpField: input.otpField, body: input.body })) {
      throw new BadRequestException(
        'برای فعال‌سازی سبد خرید رهاشده، تعریف حداقل یک فیلد شماره موبایل (مانند mobile یا فیلد از نوع tel) در فرم الزامی است',
      );
    }
    validateWebhookConfig('وب‌هوک سبد خرید رهاشده', {
      url: input.abandonedWebhookUrl,
      method: input.abandonedWebhookMethod,
      headers: input.abandonedWebhookHeaders,
      bodyTemplate: input.abandonedWebhookBodyTemplate,
      paymentEnabled: input.paymentEnabled,
      attachedProducts,
      fieldNamesLower,
    });
  }
}

export function normalizePartialOrderPayload(
  body: unknown,
  rawPayload: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...rawPayload };
  if (typeof payload.quantity === 'string') {
    payload.quantity = normalizeDigits(payload.quantity.trim());
  }

  const fields = Array.isArray(body) ? (body as FormFieldDef[]) : [];
  for (const field of fields) {
    const name = typeof field.name === 'string' ? field.name.trim() : '';
    if (!name) continue;
    const type =
      typeof field.type === 'string' ? field.type.toLowerCase() : 'text';
    let val = payload[name];
    if (typeof val === 'string') {
      let s = val.trim();
      if (
        type !== 'password' &&
        (type === 'number' ||
          type === 'tel' ||
          type === 'date' ||
          (typeof field.pattern === 'string' && field.pattern.trim() !== ''))
      ) {
        s = normalizeDigits(s);
      }
      if (type === 'tel') {
        s = s.replace(/[\s()-]/g, '');
      }
      val = s;
      payload[name] = val;
    }
  }
  return payload;
}

export function validateAndNormalizePayload(
  body: unknown,
  rawPayload: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...rawPayload };
  if (typeof payload.quantity === 'string') {
    payload.quantity = normalizeDigits(payload.quantity.trim());
  }

  const fields = Array.isArray(body) ? (body as FormFieldDef[]) : [];
  for (const field of fields) {
    const name = typeof field.name === 'string' ? field.name.trim() : '';
    if (!name) continue;
    const label =
      (typeof field.label === 'string' && field.label.trim()) || name;
    const type =
      typeof field.type === 'string' ? field.type.toLowerCase() : 'text';

    let val = payload[name];
    if (
      (val === undefined || val === null || val === '') &&
      field.defaultValue !== undefined &&
      field.defaultValue !== null &&
      field.defaultValue !== ''
    ) {
      val = field.defaultValue;
    }

    if (typeof val === 'string') {
      let s = val.trim();
      if (
        type !== 'password' &&
        (type === 'number' ||
          type === 'tel' ||
          type === 'date' ||
          (typeof field.pattern === 'string' && field.pattern.trim() !== ''))
      ) {
        s = normalizeDigits(s);
      }
      if (type === 'tel') {
        s = s.replace(/[\s()-]/g, '');
      }
      val = s;
    }

    if (val !== undefined) {
      payload[name] = val;
    }

    const isEmpty =
      val === undefined ||
      val === null ||
      val === '' ||
      (type === 'checkbox' &&
        (val === false || val === 'false' || val === '0'));
    if (field.required && isEmpty) {
      throw new BadRequestException(`وارد کردن فیلد «${label}» الزامی است`);
    }

    if (val === undefined || val === null || val === '') {
      continue;
    }

    if (type === 'checkbox') {
      continue;
    }

    const strVal = String(val);

    if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal)) {
      throw new BadRequestException(
        `ایمیل واردشده در فیلد «${label}» معتبر نیست`,
      );
    }

    if (type === 'tel' && !/^\+?[0-9]{8,15}$/.test(strVal)) {
      throw new BadRequestException(
        `شماره تماس واردشده در فیلد «${label}» معتبر نیست`,
      );
    }

    if (type === 'url') {
      try {
        const parsed = new URL(strVal);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('protocol');
        }
      } catch {
        throw new BadRequestException(
          `آدرس واردشده در فیلد «${label}» معتبر نیست`,
        );
      }
    }

    if (type === 'date' && !/^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(strVal)) {
      throw new BadRequestException(
        `تاریخ واردشده در فیلد «${label}» معتبر نیست`,
      );
    }

    if (type === 'number') {
      if (!/^-?\d+(\.\d+)?$/.test(strVal) || !Number.isFinite(Number(strVal))) {
        throw new BadRequestException(`فیلد «${label}» باید عدد معتبر باشد`);
      }
      const numVal = Number(strVal);
      const min = optionalFiniteNumber(field.min);
      const max = optionalFiniteNumber(field.max);
      if (min !== undefined && numVal < min) {
        throw new BadRequestException(
          `مقدار فیلد «${label}» نباید کمتر از ${min} باشد`,
        );
      }
      if (max !== undefined && numVal > max) {
        throw new BadRequestException(
          `مقدار فیلد «${label}» نباید بیشتر از ${max} باشد`,
        );
      }
    }

    if (
      type === 'select' &&
      Array.isArray(field.options) &&
      field.options.length > 0
    ) {
      const allowed = new Set(
        field.options
          .map((opt) => {
            if (opt && typeof opt === 'object') {
              const obj = opt as Record<string, unknown>;
              return String(obj.value ?? obj.label ?? '').trim();
            }
            return String(opt ?? '').trim();
          })
          .filter(Boolean),
      );
      if (allowed.size > 0 && !allowed.has(strVal)) {
        throw new BadRequestException(
          `گزینه انتخاب‌شده برای فیلد «${label}» معتبر نیست`,
        );
      }
    }

    const minLength = optionalFiniteNumber(field.minLength);
    const maxLength = optionalFiniteNumber(field.maxLength);
    if (minLength !== undefined && strVal.length < minLength) {
      throw new BadRequestException(
        `طول فیلد «${label}» نباید کمتر از ${minLength} کاراکتر باشد`,
      );
    }
    if (maxLength !== undefined && strVal.length > maxLength) {
      throw new BadRequestException(
        `طول فیلد «${label}» نباید بیشتر از ${maxLength} کاراکتر باشد`,
      );
    }

    if (typeof field.pattern === 'string' && field.pattern.trim() !== '') {
      const re = new RegExp(field.pattern);
      if (!re.test(strVal)) {
        throw new BadRequestException(`مقدار فیلد «${label}» معتبر نیست`);
      }
    }
  }

  return payload;
}

export function parseOrderQuantity(rawQuantity: unknown): number {
  if (
    rawQuantity === undefined ||
    rawQuantity === null ||
    String(rawQuantity).trim() === ''
  ) {
    return 1;
  }
  const normalized = normalizeDigits(String(rawQuantity).trim());
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new BadRequestException(
      'تعداد سفارش (quantity) باید یک عدد صحیح حداقل ۱ باشد',
    );
  }
  const qty = Number(normalized);
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > 10000) {
    throw new BadRequestException('تعداد سفارش باید بین ۱ تا ۱۰۰۰۰ باشد');
  }
  return qty;
}
