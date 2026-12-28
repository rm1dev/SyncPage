import 'jdate.js';
import {
  canonicalizePhone,
  extractPhoneFromPayload,
  normalizePhoneForStorage,
} from '../form-engine/phone.util';
import { normalizeDigits } from '../form-engine/webhook-template';

export interface PaymentFormMeta {
  otpField?: string | null;
  body?: unknown;
}

export interface PayerInfo {
  name: string | null;
  mobile: string | null;
  mobileNormalized: string | null;
}

const FULL_NAME_KEYS = [
  'fullName',
  'full_name',
  'fullname',
  'payerName',
  'payer_name',
  'customerName',
  'customer_name',
  'buyerName',
  'buyer_name',
  'recipientName',
  'recipient_name',
  'clientName',
  'client_name',
  'نام و نام خانوادگی',
  'نام کامل',
] as const;

const FIRST_NAME_KEYS = [
  'fname',
  'firstName',
  'first_name',
  'firstname',
  'f_name',
  'givenName',
  'given_name',
  'name',
  'نام',
] as const;

const LAST_NAME_KEYS = [
  'lname',
  'lastName',
  'last_name',
  'lastname',
  'l_name',
  'family',
  'familyName',
  'family_name',
  'surname',
  'نام خانوادگی',
  'فامیلی',
] as const;

const EXTRA_MOBILE_KEYS = [
  'mobile_number',
  'mobilenumber',
  'cell',
  'cell_phone',
  'tel_number',
  'telnumber',
  'contact_number',
  'contactnumber',
  'شماره موبایل',
  'موبایل',
  'تلفن همراه',
  'شماره همراه',
  'شماره تماس',
] as const;

const EXCLUDED_NAME_FIELD_RE =
  /(username|user_name|product|company|city|province|address|postal|national|code|mobile|phone|tel|email|utm|sku|card|ref|password|slug|title)/i;

const EXCLUDED_NAME_LABELS = [
  'کاربری',
  'محصول',
  'فرم',
  'شرکت',
  'استان',
  'شهر',
  'آدرس',
  'پستی',
  'کد ملی',
  'موبایل',
  'تلفن',
  'همراه',
  'ایمیل',
] as const;

const MOBILE_LABEL_KEYWORDS = [
  'موبایل',
  'تلفن همراه',
  'شماره همراه',
  'شماره تماس',
  'تلفن',
] as const;

export function normalizePersianText(input: string): string {
  return normalizeDigits(
    input
      .replace(/[\u064A\u0649\u06D0]/g, '\u06CC')
      .replace(/\u0643/g, '\u06A9')
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/\u200C/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toCleanString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const trimmed = String(value).trim();
    return trimmed || null;
  }
  return null;
}

function getFormFields(
  form: PaymentFormMeta | null | undefined,
): Array<Record<string, unknown>> {
  if (!form || !Array.isArray(form.body)) return [];
  return form.body.filter((item): item is Record<string, unknown> =>
    isPlainObject(item),
  );
}

function findPayloadValueByKey(
  payload: Record<string, unknown>,
  key: string,
): string | null {
  if (Object.prototype.hasOwnProperty.call(payload, key)) {
    const direct = toCleanString(payload[key]);
    if (direct) return direct;
  }
  const normalizedTarget = normalizePersianText(key);
  for (const [entryKey, entryValue] of Object.entries(payload)) {
    if (normalizePersianText(entryKey) === normalizedTarget) {
      const cleaned = toCleanString(entryValue);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function findFirstPayloadValue(
  payload: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const found = findPayloadValueByKey(payload, key);
    if (found) return found;
  }
  return null;
}

function joinFirstAndLastName(
  first: string | null,
  last: string | null,
): string | null {
  if (first && last) {
    const normFirst = normalizePersianText(first);
    const normLast = normalizePersianText(last);
    if (normLast && normFirst.includes(normLast)) {
      return first;
    }
    return `${first} ${last}`;
  }
  return first ?? last ?? null;
}

export function extractPayerName(
  form: PaymentFormMeta | null | undefined,
  payload: unknown,
): string | null {
  if (!isPlainObject(payload)) return null;

  const fullName = findFirstPayloadValue(payload, FULL_NAME_KEYS);
  if (fullName) return fullName;

  const firstName = findFirstPayloadValue(payload, FIRST_NAME_KEYS);
  const lastName = findFirstPayloadValue(payload, LAST_NAME_KEYS);
  if (firstName || lastName) {
    return joinFirstAndLastName(firstName, lastName);
  }

  let fallbackFirst: string | null = null;
  let fallbackLast: string | null = null;

  for (const field of getFormFields(form)) {
    const fieldName = typeof field.name === 'string' ? field.name.trim() : '';
    const fieldLabel =
      typeof field.label === 'string' ? field.label.trim() : '';
    const fieldType =
      typeof field.type === 'string' ? field.type.trim().toLowerCase() : '';

    if (!fieldName || !fieldLabel) continue;
    if (fieldType !== '' && fieldType !== 'text') continue;
    if (EXCLUDED_NAME_FIELD_RE.test(fieldName)) continue;

    const normLabel = normalizePersianText(fieldLabel);
    if (EXCLUDED_NAME_LABELS.some((bad) => normLabel.includes(bad))) continue;

    const value = findPayloadValueByKey(payload, fieldName);
    if (!value) continue;

    if (
      normLabel.includes('نام و نام خانوادگی') ||
      normLabel.includes('نام کامل') ||
      normLabel.includes('full name')
    ) {
      return value;
    }

    if (
      !fallbackLast &&
      (normLabel.includes('نام خانوادگی') ||
        normLabel.includes('فامیلی') ||
        normLabel.includes('last name'))
    ) {
      fallbackLast = value;
      continue;
    }

    if (
      !fallbackFirst &&
      ((normLabel.includes('نام') &&
        !normLabel.includes('خانوادگی') &&
        !normLabel.includes('فامیلی')) ||
        normLabel.includes('first name'))
    ) {
      fallbackFirst = value;
    }
  }

  return joinFirstAndLastName(fallbackFirst, fallbackLast);
}

export function extractPayerMobile(
  form: PaymentFormMeta | null | undefined,
  payload: unknown,
): { display: string; canonical: string; normalized: string } | null {
  if (!isPlainObject(payload)) return null;

  const extracted = extractPhoneFromPayload(form ?? {}, payload);
  if (extracted) {
    return {
      display: extracted.canonical || extracted.normalized,
      canonical: extracted.canonical,
      normalized: extracted.normalized,
    };
  }

  const fromExtraKey = findFirstPayloadValue(payload, EXTRA_MOBILE_KEYS);
  if (fromExtraKey) {
    const normalized = normalizePhoneForStorage(fromExtraKey);
    if (normalized) {
      const canonical = canonicalizePhone(normalized);
      return {
        display: canonical || normalized,
        canonical,
        normalized,
      };
    }
  }

  for (const field of getFormFields(form)) {
    const fieldName = typeof field.name === 'string' ? field.name.trim() : '';
    const fieldLabel =
      typeof field.label === 'string' ? field.label.trim() : '';
    if (!fieldName || !fieldLabel) continue;

    const normLabel = normalizePersianText(fieldLabel);
    if (!MOBILE_LABEL_KEYWORDS.some((kw) => normLabel.includes(kw))) continue;

    const rawValue = findPayloadValueByKey(payload, fieldName);
    if (!rawValue) continue;
    const normalized = normalizePhoneForStorage(rawValue);
    if (!normalized) continue;
    const canonical = canonicalizePhone(normalized);
    return {
      display: canonical || normalized,
      canonical,
      normalized,
    };
  }

  return null;
}

export function extractPayerInfo(
  form: PaymentFormMeta | null | undefined,
  payload: unknown,
): PayerInfo {
  const name = extractPayerName(form, payload);
  const mobile = extractPayerMobile(form, payload);
  return {
    name,
    mobile: mobile?.display ?? null,
    mobileNormalized: mobile?.canonical || mobile?.normalized || null,
  };
}

export function matchesPayerName(
  payerName: string | null,
  query: string,
): boolean {
  const normQuery = normalizePersianText(query);
  if (!normQuery) return true;
  if (!payerName) return false;

  const normName = normalizePersianText(payerName);
  const tokens = normQuery.split(' ').filter(Boolean);
  if (tokens.every((token) => normName.includes(token))) {
    return true;
  }

  const compactName = normName.replace(/ /g, '');
  const compactQuery = normQuery.replace(/ /g, '');
  return compactName.includes(compactQuery);
}

export function matchesPayerMobile(
  payer: Pick<PayerInfo, 'mobile' | 'mobileNormalized'>,
  query: string,
): boolean {
  const cleaned = normalizePhoneForStorage(query)
    .replace(/\./g, '')
    .toLowerCase();
  if (!cleaned) return true;
  if (!payer.mobile && !payer.mobileNormalized) return false;

  const haystacks = new Set<string>();
  const addHaystack = (value: string | null | undefined) => {
    if (!value) return;
    const norm = normalizePhoneForStorage(value).toLowerCase();
    if (!norm) return;
    haystacks.add(norm);
    haystacks.add(norm.replace(/^\+/, ''));
  };

  addHaystack(payer.mobile);
  addHaystack(payer.mobileNormalized);

  const canonical = canonicalizePhone(payer.mobileNormalized ?? payer.mobile);
  if (canonical) {
    haystacks.add(canonical);
    if (canonical.startsWith('09')) {
      const bare = canonical.slice(1);
      haystacks.add(`98${bare}`);
      haystacks.add(`0098${bare}`);
      haystacks.add(`+98${bare}`);
    }
  }

  const needles = new Set<string>();
  needles.add(cleaned);
  needles.add(cleaned.replace(/^\+/, ''));

  const canonicalQuery = canonicalizePhone(cleaned);
  if (canonicalQuery) {
    needles.add(canonicalQuery);
  }

  const partialIr = /^(?:\+|00)?98(9\d*)$/.exec(cleaned);
  if (partialIr) {
    needles.add(`0${partialIr[1]}`);
  }

  for (const needle of needles) {
    if (!needle) continue;
    for (const haystack of haystacks) {
      if (haystack && haystack.includes(needle)) {
        return true;
      }
    }
  }

  return false;
}

export function parseJalaliDateBoundary(
  raw: string | undefined,
  boundary: 'start' | 'end',
): { date?: Date; invalid?: boolean } {
  const trimmed = raw?.trim();
  if (!trimmed) return {};

  const normalized = normalizeDigits(trimmed);
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(normalized);
  if (!match) return { invalid: true };

  const jy = Number(match[1]);
  const jm = Number(match[2]);
  const jd = Number(match[3]);
  if (jy < 1300 || jy > 1500 || jm < 1 || jm > 12 || jd < 1 || jd > 31) {
    return { invalid: true };
  }

  if (
    typeof Date.jalaliToGregorian !== 'function' ||
    typeof Date.gregorianToJalali !== 'function'
  ) {
    return { invalid: true };
  }

  // jdate.js uses 0-based months (0..11) for both Jalali and Gregorian values.
  const gregorian = Date.jalaliToGregorian(jy, jm - 1, jd);
  if (
    !gregorian ||
    !Number.isFinite(gregorian.year) ||
    !Number.isFinite(gregorian.month) ||
    !Number.isFinite(gregorian.date)
  ) {
    return { invalid: true };
  }

  const roundTrip = Date.gregorianToJalali(
    gregorian.year,
    gregorian.month,
    gregorian.date,
  );
  if (
    !roundTrip ||
    roundTrip.year !== jy ||
    roundTrip.month !== jm - 1 ||
    roundTrip.date !== jd
  ) {
    return { invalid: true };
  }

  const date =
    boundary === 'start'
      ? new Date(gregorian.year, gregorian.month, gregorian.date, 0, 0, 0, 0)
      : new Date(
          gregorian.year,
          gregorian.month,
          gregorian.date,
          23,
          59,
          59,
          999,
        );

  if (Number.isNaN(date.getTime())) return { invalid: true };
  return { date };
}

export function formatPaymentJalaliDate(
  date: Date | string | null | undefined,
): string {
  if (!date) return '';
  const d = typeof date === 'string' ? new Date(date) : new Date(date);
  if (Number.isNaN(d.getTime())) return '';

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const timePart = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  if (typeof d.jalaliSync === 'function') {
    d.jalaliSync();
  }
  const j = d.jalali as
    { year?: number; month?: number; date?: number } | undefined;
  if (
    j &&
    typeof j.year === 'number' &&
    typeof j.month === 'number' &&
    typeof j.date === 'number'
  ) {
    return `${j.year}/${pad2(j.month + 1)}/${pad2(j.date)} ${timePart}`;
  }

  if (typeof Date.gregorianToJalali === 'function') {
    const gj = Date.gregorianToJalali(
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
    );
    if (
      gj &&
      Number.isFinite(gj.year) &&
      Number.isFinite(gj.month) &&
      Number.isFinite(gj.date)
    ) {
      return `${gj.year}/${pad2(gj.month + 1)}/${pad2(gj.date)} ${timePart}`;
    }
  }

  return d.toLocaleString('fa-IR');
}

export function parsePositiveIntFilter(
  raw: string | undefined,
  options?: {
    stripHash?: boolean;
    stripCommas?: boolean;
    allowZero?: boolean;
  },
): { value?: number; invalid?: boolean } {
  const trimmed = raw?.trim();
  if (!trimmed) return {};

  let cleaned = normalizeDigits(trimmed);
  if (options?.stripHash) {
    cleaned = cleaned.replace(/^#+\s*/, '');
  }
  if (options?.stripCommas) {
    cleaned = cleaned.replace(/[,٬،\s]/g, '');
  }

  if (!/^\d+$/.test(cleaned)) {
    return { invalid: true };
  }

  const value = Number(cleaned);
  const min = options?.allowZero ? 0 : 1;
  if (!Number.isSafeInteger(value) || value < min || value > 2147483647) {
    return { invalid: true };
  }

  return { value };
}
