import { SetMetadata } from '@nestjs/common';
import { AdminPermission } from './admin-permissions';

export const REQUIRED_PERMISSIONS_KEY = 'admin_required_permissions';
export const ALLOW_ANY_ADMIN_KEY = 'admin_allow_any';

export const RequirePermissions = (...permissions: AdminPermission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

export const AllowAnyAdmin = () => SetMetadata(ALLOW_ANY_ADMIN_KEY, true);
