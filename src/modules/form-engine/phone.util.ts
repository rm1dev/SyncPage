import { normalizeDigits } from './webhook-template';

export const KNOWN_PHONE_FIELD_NAMES = [
  'mobile',
  'phone',
  'tel',
  'phone_number',
  'phonenumber',
  'cellphone',
];

function getBodyFields(body: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(body)) return [];
  return body.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === 'object' && !Array.isArray(item),
  );
}

export function findFormPhoneFieldDef(form: {
  otpField?: string | null;
  body?: unknown;
}): Record<string, unknown> | null {
  const fields = getBodyFields(form.body);
  const otpFieldLower = form.otpField?.trim().toLowerCase();

  if (otpFieldLower) {
    const match = fields.find(
      (f) =>
        typeof f.name === 'string' &&
        f.name.trim().toLowerCase() === otpFieldLower,
    );
    if (match) return match;
  }

  for (const known of KNOWN_PHONE_FIELD_NAMES) {
    const match = fields.find(
      (f) =>
        typeof f.name === 'string' && f.name.trim().toLowerCase() === known,
    );
    if (match) return match;
  }

  const telField = fields.find(
    (f) => typeof f.type === 'string' && f.type.trim().toLowerCase() === 'tel',
  );
  return telField ?? null;
}

export function resolveFormPhoneFieldName(form: {
  otpField?: string | null;
  body?: unknown;
}): string {
  const def = findFormPhoneFieldDef(form);
  if (def && typeof def.name === 'string' && def.name.trim()) {
    return def.name.trim();
  }
  return form.otpField?.trim() || 'mobile';
}

export function hasFormPhoneField(form: {
  otpField?: string | null;
  body?: unknown;
}): boolean {
  return findFormPhoneFieldDef(form) !== null;
}

export function normalizePhoneForStorage(raw: unknown): string {
  const str =
    typeof raw === 'string'
      ? raw
      : typeof raw === 'number' && Number.isFinite(raw)
        ? String(raw)
        : '';
  return normalizeDigits(str)
    .trim()
    .replace(/[\s()-]/g, '');
}

export function canonicalizePhone(raw: unknown): string {
  const normalized = normalizePhoneForStorage(raw).toLowerCase();
  if (!normalized) return '';
  const irIntl = /^(?:\+|00)?98(9\d{9})$/.exec(normalized);
  if (irIntl) {
    return `0${irIntl[1]}`;
  }
  const irBare = /^(9\d{9})$/.exec(normalized);
  if (irBare) {
    return `0${irBare[1]}`;
  }
  return normalized;
}

export function isValidPhoneNumber(normalized: string): boolean {
  return /^\+?[0-9]{8,15}$/.test(normalized);
}

function findPayloadEntry(
  payload: Record<string, unknown>,
  candidate: string,
): { key: string; value: unknown } | null {
  if (Object.prototype.hasOwnProperty.call(payload, candidate)) {
    return { key: candidate, value: payload[candidate] };
  }
  const lower = candidate.toLowerCase();
  for (const key of Object.keys(payload)) {
    if (key.toLowerCase() === lower) {
      return { key, value: payload[key] };
    }
  }
  return null;
}

export function extractPhoneFromPayload(
  form: { otpField?: string | null; body?: unknown },
  payload: Record<string, unknown>,
): {
  fieldName: string;
  rawValue: string;
  normalized: string;
  canonical: string;
} | null {
  const candidates: string[] = [];
  const addCandidate = (name: string | null | undefined) => {
    const trimmed = name?.trim();
    if (!trimmed) return;
    if (!candidates.some((c) => c.toLowerCase() === trimmed.toLowerCase())) {
      candidates.push(trimmed);
    }
  };

  addCandidate(resolveFormPhoneFieldName(form));
  addCandidate(form.otpField);
  for (const known of KNOWN_PHONE_FIELD_NAMES) {
    addCandidate(known);
  }
  for (const field of getBodyFields(form.body)) {
    if (
      typeof field.type === 'string' &&
      field.type.trim().toLowerCase() === 'tel' &&
      typeof field.name === 'string'
    ) {
      addCandidate(field.name);
    }
  }

  for (const candidate of candidates) {
    const entry = findPayloadEntry(payload, candidate);
    if (!entry) continue;
    const { value } = entry;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const rawValue = typeof value === 'string' ? value : String(value);
    const normalized = normalizePhoneForStorage(rawValue);
    if (!normalized) continue;
    return {
      fieldName: entry.key,
      rawValue,
      normalized,
      canonical: canonicalizePhone(normalized),
    };
  }

  return null;
}
