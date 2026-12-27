export const SESSION_COOKIE_NAME = 'sp_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
export const MIN_PASSWORD_LENGTH = 8;

export type AdminRoleName = 'SUPER_ADMIN' | 'USER';

export interface AdminPrincipal {
  kind: 'session' | 'api_token';
  id: string | null;
  username: string;
  displayName: string;
  role: AdminRoleName;
  permissions: string[];
}

const BLOCKED_NEXT_PATHS = new Set([
  '/spadmin/login',
  '/spadmin/setup',
  '/spadmin/logout',
]);

export function sanitizeNextPath(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/[\r\n\\]/.test(trimmed)) return undefined;
  if (!trimmed.startsWith('/spadmin')) return undefined;
  if (trimmed.startsWith('//')) return undefined;

  const withoutHash = trimmed.split('#')[0] ?? '';
  const pathname = (withoutHash.split('?')[0] ?? '').replace(/\/+$/, '') || '/';

  if (BLOCKED_NEXT_PATHS.has(pathname)) return undefined;
  if (
    trimmed !== '/spadmin' &&
    !trimmed.startsWith('/spadmin/') &&
    !trimmed.startsWith('/spadmin?')
  ) {
    return undefined;
  }

  return trimmed;
}

declare module 'express-serve-static-core' {
  interface Request {
    adminUser?: AdminPrincipal;
  }
}
