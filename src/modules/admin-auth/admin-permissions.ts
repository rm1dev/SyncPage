import { Response } from 'express';
import { getLocalVersion } from '../../common/app-version';
import { AdminPrincipal } from './admin-auth.types';

export enum AdminPermission {
  PAYMENTS_VIEW = 'payments:view',
  PAYMENTS_EXPORT = 'payments:export',
}

export interface AdminPermissionDefinition {
  key: AdminPermission;
  label: string;
  description: string;
  group: string;
}

export interface AdminPermissionPreset {
  id: string;
  label: string;
  description: string;
  permissions: AdminPermission[];
  permissionsCsv: string;
}

export interface AdminCanMap {
  isSuperAdmin: boolean;
  dashboard: boolean;
  forms: boolean;
  profiles: boolean;
  products: boolean;
  landings: boolean;
  submissions: boolean;
  paymentsView: boolean;
  paymentsExport: boolean;
  paymentsLeadInfo: boolean;
  developers: boolean;
  nodes: boolean;
  settings: boolean;
  usersManage: boolean;
}

export const ALL_ADMIN_PERMISSIONS: readonly AdminPermission[] = [
  AdminPermission.PAYMENTS_VIEW,
  AdminPermission.PAYMENTS_EXPORT,
];

const PERMISSION_SET = new Set<string>(ALL_ADMIN_PERMISSIONS);

export const ADMIN_PERMISSION_DEFINITIONS: readonly AdminPermissionDefinition[] =
  [
    {
      key: AdminPermission.PAYMENTS_VIEW,
      label: 'مشاهده پرداخت‌ها',
      description:
        'مشاهده نام و شماره موبایل پرداخت‌کننده، جزئیات تراکنش‌ها، آمار خلاصه و فیلتر روی همه فیلدها و تاریخ',
      group: 'پرداخت‌ها',
    },
    {
      key: AdminPermission.PAYMENTS_EXPORT,
      label: 'خروجی اکسل پرداخت‌ها',
      description:
        'دانلود فایل اکسل از لیست تراکنش‌ها شامل نام، شماره موبایل، جزئیات پرداخت و فیلترهای اعمال‌شده',
      group: 'پرداخت‌ها',
    },
  ];

const PERMISSION_LABELS = new Map<string, string>(
  ADMIN_PERMISSION_DEFINITIONS.map((def) => [def.key, def.label]),
);

export const ADMIN_PERMISSION_PRESETS: readonly AdminPermissionPreset[] = [
  {
    id: 'payments_view_only',
    label: 'فقط مشاهده پرداخت‌ها',
    description:
      'دسترسی فقط-خواندنی به نام، شماره موبایل، اطلاعات پرداخت، آمار و فیلترها',
    permissions: [AdminPermission.PAYMENTS_VIEW],
    permissionsCsv: 'payments:view',
  },
  {
    id: 'payments_view_export',
    label: 'مشاهده و خروجی اکسل پرداخت‌ها',
    description: 'مشاهده پرداخت‌ها به همراه دانلود فایل اکسل',
    permissions: [
      AdminPermission.PAYMENTS_VIEW,
      AdminPermission.PAYMENTS_EXPORT,
    ],
    permissionsCsv: 'payments:view,payments:export',
  },
  {
    id: 'clear_all',
    label: 'پاک کردن همه',
    description: 'حذف تمام تیک‌های دسترسی',
    permissions: [],
    permissionsCsv: '',
  },
];

export function normalizePermissions(raw: unknown): AdminPermission[] {
  const candidates: string[] = [];
  if (typeof raw === 'string') {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed) candidates.push(trimmed);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }
  }

  const unique = new Set<AdminPermission>();
  for (const key of candidates) {
    if (PERMISSION_SET.has(key)) {
      unique.add(key as AdminPermission);
    }
  }
  return Array.from(unique);
}

export function getPermissionLabel(key: string): string {
  return PERMISSION_LABELS.get(key) ?? key;
}

export function hasPermission(
  principal: AdminPrincipal | null | undefined,
  perm: AdminPermission,
): boolean {
  if (!principal) return false;
  if (principal.role === 'SUPER_ADMIN') return true;
  return principal.permissions.includes(perm);
}

export function getDefaultLandingPath(
  principal: AdminPrincipal | null | undefined,
): string {
  if (!principal) return '/spadmin/login';
  if (principal.role === 'SUPER_ADMIN') return '/spadmin';
  if (hasPermission(principal, AdminPermission.PAYMENTS_VIEW)) {
    return '/spadmin/payments';
  }
  return '/spadmin/no-access';
}

export function buildCanMap(
  principal: AdminPrincipal | null | undefined,
): AdminCanMap {
  const isSuperAdmin = principal?.role === 'SUPER_ADMIN';
  return {
    isSuperAdmin,
    dashboard: isSuperAdmin,
    forms: isSuperAdmin,
    profiles: isSuperAdmin,
    products: isSuperAdmin,
    landings: isSuperAdmin,
    submissions: isSuperAdmin,
    paymentsView: hasPermission(principal, AdminPermission.PAYMENTS_VIEW),
    paymentsExport: hasPermission(principal, AdminPermission.PAYMENTS_EXPORT),
    paymentsLeadInfo: isSuperAdmin,
    developers: isSuperAdmin,
    nodes: isSuperAdmin,
    settings: isSuperAdmin,
    usersManage: isSuperAdmin,
  };
}

export function attachAdminLocals(
  res: Response,
  principal: AdminPrincipal | null | undefined,
): void {
  if (!res?.locals) return;
  const locals = res.locals as Record<string, unknown>;
  locals.appVersion = getLocalVersion();
  locals.currentUser = principal
    ? {
        id: principal.id,
        username: principal.username,
        displayName: principal.displayName,
        role: principal.role,
        isSuperAdmin: principal.role === 'SUPER_ADMIN',
        permissions: principal.permissions,
      }
    : null;
  locals.defaultLandingPath = getDefaultLandingPath(principal);
  locals.can = buildCanMap(principal);
}
