import { BadRequestException } from '@nestjs/common';

export const SYSTEM_WEBHOOK_VARIABLES = new Set([
  'form_key',
  'form_title',
  'form_slug',
  'submission_id',
  'created_at',
  'webhook_event',
]);

export const PAYMENT_WEBHOOK_VARIABLES = new Set([
  'invoice_id',
  'payment_invoice_id',
  'payment_id',
  'payment_product_id',
  'product_id',
  'product_title',
  'product_sku',
  'quantity',
  'payment_quantity',
  'payment_status',
  'payment_paid',
  'payment_error',
  'payment_ref_id',
  'payment_card_number',
  'payment_verified_at',
  'payment_settled_at',
  'payment_amount',
  'product_price',
  'product_special_price',
  'product_final_price',
  'product_discount',
  'unit_discount',
  'total_discount',
  'payment_total_discount',
  'order_products_json',
  'products_json',
  'discount_products_json',
  'discount_products_torial_json',
  'discount_products_rial_json',
]);

export const SKU_REQUIRED_WEBHOOK_VARIABLES = new Set([
  'product_sku',
  'order_products_json',
  'products_json',
  'discount_products_json',
  'discount_products_torial_json',
  'discount_products_rial_json',
]);

const STRUCTURED_JSON_VARIABLES = new Set([
  'order_products_json',
  'products_json',
  'discount_products_json',
  'discount_products_torial_json',
  'discount_products_rial_json',
]);

export interface WebhookPaymentContext {
  id: string;
  invoiceNumber?: number | null;
  productId: string;
  quantity?: number;
  unitPrice?: number | null;
  unitSpecialPrice?: number | null;
  amount: number;
  status: string;
  refId: string | null;
  cardNumber?: string | null;
  errorMessage?: string | null;
  verifiedAt: Date | null;
  settledAt: Date | null;
  product?: {
    id: string;
    title: string;
    sku: string | null;
    price: number;
    specialPrice: number | null;
  } | null;
}

export interface WebhookTemplateContext {
  exact: Map<string, unknown>;
  lower: Map<string, unknown>;
  rawJson: Map<string, unknown>;
  cleanPayload: Record<string, unknown>;
  defaultFallback?: unknown;
}

export function normalizeDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function withoutUtmWhenDisabled(
  payload: Record<string, unknown>,
  sendUtm: boolean | undefined,
): Record<string, unknown> {
  const result = { ...payload };
  if (sendUtm === false) {
    for (const key of Object.keys(result)) {
      if (key.startsWith('sp_utm_') || key.startsWith('utm_')) {
        delete result[key];
      }
    }
  }
  return result;
}

export function computePaymentPricing(payment: WebhookPaymentContext) {
  const quantity = Math.max(1, payment.quantity ?? 1);
  const unitPrice =
    payment.unitPrice ??
    payment.product?.price ??
    Math.round(payment.amount / quantity);
  const unitSpecialPrice =
    payment.unitPrice != null
      ? (payment.unitSpecialPrice ?? null)
      : (payment.product?.specialPrice ?? null);
  const unitFinalPrice = unitSpecialPrice ?? unitPrice;
  const unitDiscount =
    unitSpecialPrice != null && unitPrice > unitSpecialPrice
      ? unitPrice - unitSpecialPrice
      : 0;
  const totalDiscount = unitDiscount * quantity;
  return {
    quantity,
    unitPrice,
    unitSpecialPrice,
    unitFinalPrice,
    unitDiscount,
    totalDiscount,
  };
}

export function coerceSkuValue(
  sku: string | null | undefined,
  fallbackProductId: string,
): string | number {
  const trimmed = sku?.trim();
  if (!trimmed) return fallbackProductId;
  const normalized = normalizeDigits(trimmed);
  if (
    /^-?(0|[1-9]\d*)$/.test(normalized) &&
    Number.isSafeInteger(Number(normalized))
  ) {
    return Number(normalized);
  }
  return trimmed;
}

export function buildWebhookContext(
  form: {
    key: string;
    title: string;
    slug?: string;
    sendUtmToWebhook?: boolean;
  },
  submission: {
    id: string;
    payload: Record<string, unknown>;
    createdAt: Date;
    payment?: WebhookPaymentContext | null;
  },
  options?: { webhookKind?: 'STANDARD' | 'ABANDONED_CART' },
): WebhookTemplateContext {
  const exact = new Map<string, unknown>();
  const lower = new Map<string, unknown>();
  const rawJson = new Map<string, unknown>();

  const setScalar = (key: string, value: unknown) => {
    exact.set(key, value);
    lower.set(key.toLowerCase(), value);
  };
  const setJson = (key: string, value: unknown) => {
    rawJson.set(key.toLowerCase(), value);
    setScalar(key, value);
  };

  const cleanPayload = withoutUtmWhenDisabled(
    submission.payload || {},
    form.sendUtmToWebhook,
  );
  for (const [key, value] of Object.entries(cleanPayload)) {
    setScalar(key, value);
  }

  // System variables override payload keys of the same name.
  setScalar('form_key', form.key);
  setScalar('form_title', form.title);
  setScalar('form_slug', form.slug ?? '');
  setScalar('submission_id', submission.id);
  setScalar('created_at', submission.createdAt.toISOString());
  setScalar(
    'webhook_event',
    options?.webhookKind === 'ABANDONED_CART'
      ? 'abandoned_cart'
      : submission.payment
        ? 'payment_completed'
        : 'form_submission',
  );

  const payment = submission.payment;
  if (payment) {
    const pricing = computePaymentPricing(payment);
    const skuValue = coerceSkuValue(payment.product?.sku, payment.productId);
    const invoiceId = payment.invoiceNumber ?? (payment.id ? payment.id : null);
    const orderProducts = [{ price_id: skuValue, quantity: pricing.quantity }];
    const discountProductsToman =
      pricing.totalDiscount > 0
        ? [{ price_id: skuValue, total_discount: pricing.totalDiscount }]
        : [];
    const discountProductsRial =
      pricing.totalDiscount > 0
        ? [{ price_id: skuValue, total_discount: pricing.totalDiscount * 10 }]
        : [];

    setScalar('invoice_id', invoiceId);
    setScalar('payment_invoice_id', invoiceId);
    setScalar('payment_id', payment.id);
    setScalar('payment_product_id', payment.productId);
    setScalar('product_id', payment.productId);
    setScalar('product_title', payment.product?.title ?? '');
    setScalar('product_sku', skuValue);
    setScalar('quantity', pricing.quantity);
    setScalar('payment_quantity', pricing.quantity);
    setScalar('payment_status', payment.status);
    setScalar('payment_paid', payment.status === 'COMPLETED' ? 'yes' : 'no');
    setScalar('payment_error', payment.errorMessage ?? '');
    setScalar('payment_ref_id', payment.refId ?? '');
    setScalar('payment_card_number', payment.cardNumber ?? '');
    setScalar('payment_verified_at', payment.verifiedAt?.toISOString() ?? '');
    setScalar('payment_settled_at', payment.settledAt?.toISOString() ?? '');
    setScalar('payment_amount', payment.amount);
    setScalar('product_price', pricing.unitPrice);
    setScalar('product_special_price', pricing.unitSpecialPrice);
    setScalar('product_final_price', pricing.unitFinalPrice);
    setScalar('product_discount', pricing.unitDiscount);
    setScalar('unit_discount', pricing.unitDiscount);
    setScalar('total_discount', pricing.totalDiscount);
    setScalar('payment_total_discount', pricing.totalDiscount);

    setJson('order_products_json', orderProducts);
    setJson('products_json', orderProducts);
    setJson('discount_products_json', discountProductsToman);
    setJson('discount_products_toRial_json', discountProductsRial);
    setJson('discount_products_rial_json', discountProductsRial);
  }

  return { exact, lower, rawJson, cleanPayload };
}

type ForcedString = { __forceString: true; value: string };

function isForcedString(value: unknown): value is ForcedString {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__forceString' in value &&
    (value as ForcedString).__forceString === true
  );
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = normalizeDigits(value.trim());
    if (!trimmed || !/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function resolveVariable(
  ctx: WebhookTemplateContext,
  name: string,
): { found: boolean; value: unknown; isStructuredJson: boolean } {
  const lowerName = name.toLowerCase();
  if (ctx.rawJson.has(lowerName)) {
    return {
      found: true,
      value: ctx.rawJson.get(lowerName),
      isStructuredJson: true,
    };
  }
  if (ctx.exact.has(name)) {
    return { found: true, value: ctx.exact.get(name), isStructuredJson: false };
  }
  if (ctx.lower.has(lowerName)) {
    return {
      found: true,
      value: ctx.lower.get(lowerName),
      isStructuredJson: false,
    };
  }
  if (lowerName.endsWith('_torial') && name.length > 7) {
    const baseName = name.slice(0, -7);
    const base = resolveVariable(ctx, baseName);
    if (base.found) {
      const n = parseFiniteNumber(base.value);
      return {
        found: true,
        value: n !== null ? Math.round(n * 10) : 0,
        isStructuredJson: false,
      };
    }
    if (ctx.defaultFallback !== undefined) {
      const n = parseFiniteNumber(ctx.defaultFallback);
      return {
        found: true,
        value: n !== null ? Math.round(n * 10) : 0,
        isStructuredJson: false,
      };
    }
    return { found: false, value: 0, isStructuredJson: false };
  }
  if (ctx.defaultFallback !== undefined) {
    return {
      found: true,
      value: ctx.defaultFallback,
      isStructuredJson: false,
    };
  }
  return { found: false, value: undefined, isStructuredJson: false };
}

type MatchedToken =
  | {
      kind: 'fn';
      length: number;
      fn: 'torial' | 'tonumber' | 'tostring';
      varName?: string;
      literal?: string;
    }
  | {
      kind: 'var';
      length: number;
      varName: string;
    };

const FN_TOKEN_RE =
  /^(toRial|toNumber|toString)\s*\(\s*(?:\$([A-Za-z0-9_]+)\$|\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_.-]+))\s*\)/i;
const DOLLAR_TOKEN_RE = /^\$([A-Za-z0-9_]+)\$/;
const BRACE_TOKEN_RE = /^\{([A-Za-z0-9_]+)\}/;

function matchToken(slice: string): MatchedToken | null {
  const fnMatch = slice.match(FN_TOKEN_RE);
  if (fnMatch) {
    const fn = fnMatch[1].toLowerCase() as 'torial' | 'tonumber' | 'tostring';
    const varName = fnMatch[2] || fnMatch[3];
    const bareArg = fnMatch[4];
    if (varName) {
      return { kind: 'fn', length: fnMatch[0].length, fn, varName };
    }
    const normBare = normalizeDigits(bareArg);
    if (/^-?\d+(\.\d+)?$/.test(normBare)) {
      return { kind: 'fn', length: fnMatch[0].length, fn, literal: normBare };
    }
    return { kind: 'fn', length: fnMatch[0].length, fn, varName: bareArg };
  }
  const dollarMatch = slice.match(DOLLAR_TOKEN_RE);
  if (dollarMatch) {
    return {
      kind: 'var',
      length: dollarMatch[0].length,
      varName: dollarMatch[1],
    };
  }
  const braceMatch = slice.match(BRACE_TOKEN_RE);
  if (braceMatch) {
    return {
      kind: 'var',
      length: braceMatch[0].length,
      varName: braceMatch[1],
    };
  }
  return null;
}

function evaluateToken(
  token: MatchedToken,
  ctx: WebhookTemplateContext,
): { value: unknown; isStructuredJson: boolean } {
  if (token.kind === 'var') {
    const resolved = resolveVariable(ctx, token.varName);
    return {
      value: resolved.value,
      isStructuredJson: resolved.isStructuredJson,
    };
  }

  const rawInput =
    token.literal !== undefined
      ? token.literal
      : resolveVariable(ctx, token.varName!).value;

  if (token.fn === 'torial') {
    const num = parseFiniteNumber(rawInput);
    return {
      value: num !== null ? Math.round(num * 10) : 0,
      isStructuredJson: false,
    };
  }
  if (token.fn === 'tonumber') {
    const num = parseFiniteNumber(rawInput);
    return {
      value: num !== null ? num : 0,
      isStructuredJson: false,
    };
  }
  return {
    value: {
      __forceString: true,
      value:
        rawInput === undefined || rawInput === null ? '' : String(rawInput),
    } satisfies ForcedString,
    isStructuredJson: false,
  };
}

function tokenToText(value: unknown, isStructuredJson: boolean): string {
  if (isForcedString(value)) return value.value;
  if (isStructuredJson || (typeof value === 'object' && value !== null)) {
    return JSON.stringify(value);
  }
  if (value === undefined || value === null) return '';
  return String(value);
}

function renderPlainTokens(
  template: string,
  ctx: WebhookTemplateContext,
  transformTokenText: (text: string) => string = (s) => s,
): string {
  let out = '';
  let i = 0;
  while (i < template.length) {
    const token = matchToken(template.slice(i));
    if (token) {
      const evaluated = evaluateToken(token, ctx);
      out += transformTokenText(
        tokenToText(evaluated.value, evaluated.isStructuredJson),
      );
      i += token.length;
      continue;
    }
    out += template[i];
    i += 1;
  }
  return out;
}

export function renderWebhookUrl(
  templateUrl: string,
  ctx: WebhookTemplateContext,
): string {
  let resolvedUrl = renderPlainTokens(templateUrl, ctx, (text) =>
    encodeURIComponent(text),
  );

  try {
    const urlObj = new URL(resolvedUrl);
    for (const [key, val] of Object.entries(ctx.cleanPayload)) {
      if (
        (key.startsWith('utm_') || key.startsWith('sp_utm_')) &&
        !urlObj.searchParams.has(key) &&
        val !== undefined &&
        val !== null &&
        val !== ''
      ) {
        urlObj.searchParams.append(key, String(val));
      }
    }
    resolvedUrl = urlObj.toString();
  } catch {
    // Callers may handle invalid URLs or skip UTM appending.
  }

  return resolvedUrl;
}

export function renderWebhookHeaders(
  headers: Record<string, string>,
  ctx: WebhookTemplateContext,
): Record<string, string> {
  const rendered: Record<string, string> = {};
  for (const [name, templateVal] of Object.entries(headers)) {
    const raw = renderPlainTokens(templateVal, ctx);
    // Strip control chars / CR / LF to prevent HTTP header injection.
    rendered[name] = raw.replace(/[\r\n\x00-\x08\x0a-\x1f\x7f]/g, '');
  }
  return rendered;
}

function formatJsonUnquotedValue(
  value: unknown,
  isStructuredJson: boolean,
): string {
  if (isForcedString(value)) return JSON.stringify(value.value);
  if (isStructuredJson) return JSON.stringify(value);
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string') {
    if (value === '') return 'null';
    const norm = normalizeDigits(value.trim());
    if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(norm)) {
      const n = Number(norm);
      const isInteger = !norm.includes('.');
      if (Number.isFinite(n) && (!isInteger || Number.isSafeInteger(n))) {
        return String(n);
      }
    }
    return JSON.stringify(value);
  }
  return 'null';
}

export function renderWebhookBody(
  template: string,
  ctx: WebhookTemplateContext,
  isJson = true,
): string {
  if (!isJson) {
    return renderPlainTokens(template, ctx);
  }

  let out = '';
  let i = 0;
  let inString = false;

  while (i < template.length) {
    const ch = template[i];

    if (!inString) {
      if (ch === '"') {
        inString = true;
        out += '"';
        i += 1;
        continue;
      }
      const token = matchToken(template.slice(i));
      if (token) {
        const evaluated = evaluateToken(token, ctx);
        out += formatJsonUnquotedValue(
          evaluated.value,
          evaluated.isStructuredJson,
        );
        i += token.length;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '\\' && i + 1 < template.length) {
      out += ch + template[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += '"';
      i += 1;
      continue;
    }
    const token = matchToken(template.slice(i));
    if (token) {
      const evaluated = evaluateToken(token, ctx);
      const text = tokenToText(evaluated.value, evaluated.isStructuredJson);
      out += JSON.stringify(text).slice(1, -1);
      i += token.length;
      continue;
    }
    out += ch;
    i += 1;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    throw new BadRequestException(
      'خروجی JSON قالب بدنه وب‌هوک معتبر نیست؛ ساختار JSON را بررسی کنید.',
    );
  }
  return JSON.stringify(parsed);
}

export function extractTemplateVariables(text: string): string[] {
  const vars = new Set<string>();
  let i = 0;
  while (i < text.length) {
    const token = matchToken(text.slice(i));
    if (token) {
      const varName = token.kind === 'var' ? token.varName : token.varName;
      if (varName) {
        const lower = varName.toLowerCase();
        if (
          lower.endsWith('_torial') &&
          !STRUCTURED_JSON_VARIABLES.has(lower) &&
          varName.length > 7
        ) {
          vars.add(varName.slice(0, -7));
        } else {
          vars.add(varName);
        }
      }
      i += token.length;
      continue;
    }
    i += 1;
  }
  return [...vars];
}

export function createValidationDummyContext(): WebhookTemplateContext {
  const dummyForm = {
    key: 'sample_form',
    title: 'Sample Form',
    slug: 'sample-form',
    sendUtmToWebhook: true,
  };
  const dummySubmission = {
    id: '00000000-0000-0000-0000-000000000000',
    payload: {},
    createdAt: new Date(),
    payment: {
      id: '00000000-0000-0000-0000-000000000001',
      invoiceNumber: 1001,
      productId: '00000000-0000-0000-0000-000000000002',
      quantity: 1,
      unitPrice: 100000,
      unitSpecialPrice: 90000,
      amount: 90000,
      status: 'COMPLETED',
      refId: '123456',
      cardNumber: '603799******1234',
      verifiedAt: new Date(),
      settledAt: new Date(),
      product: {
        id: '00000000-0000-0000-0000-000000000002',
        title: 'Sample Product',
        sku: '100',
        price: 100000,
        specialPrice: 90000,
      },
    },
  };
  const ctx = buildWebhookContext(dummyForm, dummySubmission);
  ctx.defaultFallback = '100';
  return ctx;
}

export function validateJsonBodyTemplate(template: string): void {
  const ctx = createValidationDummyContext();
  try {
    renderWebhookBody(template, ctx, true);
  } catch {
    throw new BadRequestException(
      'ساختار JSON قالب بدنه وب‌هوک معتبر نیست؛ کوتیشن‌ها، کاماها و آکولادها را بررسی کنید.',
    );
  }
}
