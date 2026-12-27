import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AdminRole } from '@prisma/client';
import { Request, Response } from 'express';
import 'jdate.js';
import { AdminTokenGuard } from '../../common/guards/admin-token.guard';
import {
  ADMIN_PERMISSION_DEFINITIONS,
  ADMIN_PERMISSION_PRESETS,
  AdminPermission,
  getPermissionLabel,
  normalizePermissions,
} from './admin-permissions';
import { AdminUsersService, SafeAdminUser } from './admin-users.service';

@Controller('spadmin/users')
@UseGuards(AdminTokenGuard)
export class AdminUsersController {
  constructor(private readonly usersService: AdminUsersService) {}

  @Get()
  async usersPage(
    @Req() req: Request,
    @Res() res: Response,
    @Query('edit') editId?: string,
    @Query('resetPassword') resetPasswordId?: string,
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ): Promise<void> {
    const rawUsers = await this.usersService.list();
    let resolvedError = error;

    let editUser: SafeAdminUser | null = null;
    if (editId) {
      try {
        editUser = await this.usersService.getById(editId);
      } catch (err) {
        resolvedError =
          resolvedError ||
          (err instanceof Error ? err.message : 'کاربر پیدا نشد.');
      }
    }

    let resetPasswordUser: {
      id: string;
      username: string;
      displayName: string;
    } | null = null;
    if (resetPasswordId) {
      try {
        const found = await this.usersService.getById(resetPasswordId);
        resetPasswordUser = {
          id: found.id,
          username: found.username,
          displayName: found.displayName,
        };
      } catch (err) {
        resolvedError =
          resolvedError ||
          (err instanceof Error ? err.message : 'کاربر پیدا نشد.');
      }
    }

    const selectedPermissions = editUser
      ? editUser.permissions
      : [AdminPermission.PAYMENTS_VIEW];
    const permissionOptions = ADMIN_PERMISSION_DEFINITIONS.map((def) => ({
      ...def,
      checked: selectedPermissions.includes(def.key),
    }));

    const actorId = req.adminUser?.id ?? null;
    const users = rawUsers.map((user) => {
      const isSuperAdmin = user.role === AdminRole.SUPER_ADMIN;
      return {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        roleLabel: isSuperAdmin ? 'مدیر ارشد' : 'کاربر',
        isSuperAdmin,
        isActive: user.isActive,
        isSelf: Boolean(actorId && actorId === user.id),
        activeSessionsCount: user.activeSessionsCount,
        permissions: user.permissions,
        permissionLabels: user.permissions.map((key) => ({
          key,
          label: getPermissionLabel(key),
        })),
        lastLoginAtFa: this.formatJalali(user.lastLoginAt),
        createdAtFa: this.formatJalali(user.createdAt),
      };
    });

    const stats = {
      totalCount: rawUsers.length,
      activeCount: rawUsers.filter((u) => u.isActive).length,
      superAdminCount: rawUsers.filter((u) => u.role === AdminRole.SUPER_ADMIN)
        .length,
      activeSessionsTotal: rawUsers.reduce(
        (sum, u) => sum + u.activeSessionsCount,
        0,
      ),
    };

    res.render('admin/users', {
      layout: 'main',
      title: 'مدیریت کاربران',
      active: 'users',
      flash,
      error: resolvedError,
      showForm: Boolean(editUser),
      editUser: editUser
        ? {
            id: editUser.id,
            username: editUser.username,
            displayName: editUser.displayName,
            role: editUser.role,
            isSuperAdmin: editUser.role === AdminRole.SUPER_ADMIN,
            isActive: editUser.isActive,
            permissions: editUser.permissions,
          }
        : null,
      resetPasswordUser,
      permissionOptions,
      permissionPresets: ADMIN_PERMISSION_PRESETS,
      users,
      stats,
    });
  }

  @Post()
  async createUser(
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    try {
      await this.usersService.create({
        username: this.asString(body.username),
        displayName: this.asString(body.displayName),
        password: this.asString(body.password),
        confirmPassword: this.asString(body.confirmPassword),
        role: this.asString(body.role) || AdminRole.USER,
        permissions: normalizePermissions(body.permissions),
        isActive:
          body.isActive === undefined ? true : this.parseBoolean(body.isActive),
      });
      res.redirect(
        302,
        `/spadmin/users?flash=${encodeURIComponent('کاربر جدید با موفقیت ایجاد شد.')}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ایجاد کاربر ناموفق بود.';
      res.redirect(302, `/spadmin/users?error=${encodeURIComponent(message)}`);
    }
  }

  @Post(':id')
  async updateUser(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    try {
      await this.usersService.update(
        id,
        {
          displayName: this.asString(body.displayName),
          role: this.asString(body.role) || AdminRole.USER,
          permissions: normalizePermissions(body.permissions),
          isActive: this.parseBoolean(body.isActive),
        },
        req.adminUser?.id ?? null,
      );
      res.redirect(
        302,
        `/spadmin/users?flash=${encodeURIComponent('اطلاعات کاربر با موفقیت به‌روزرسانی شد.')}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ویرایش کاربر ناموفق بود.';
      res.redirect(
        302,
        `/spadmin/users?edit=${encodeURIComponent(id)}&error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post(':id/password')
  async resetPassword(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    try {
      await this.usersService.resetPassword(id, {
        password: this.asString(body.password),
        confirmPassword: this.asString(body.confirmPassword),
      });
      res.redirect(
        302,
        `/spadmin/users?flash=${encodeURIComponent('رمز عبور کاربر با موفقیت تغییر یافت و نشست‌های فعال لغو شدند.')}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'تغییر رمز عبور ناموفق بود.';
      res.redirect(
        302,
        `/spadmin/users?resetPassword=${encodeURIComponent(id)}&error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post(':id/toggle-active')
  async toggleActive(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const updated = await this.usersService.toggleActive(
        id,
        req.adminUser?.id ?? null,
      );
      const msg = updated.isActive
        ? 'حساب کاربری فعال شد.'
        : 'حساب کاربری غیرفعال شد و نشست‌های فعال آن لغو شدند.';
      res.redirect(302, `/spadmin/users?flash=${encodeURIComponent(msg)}`);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'تغییر وضعیت کاربر ناموفق بود.';
      res.redirect(302, `/spadmin/users?error=${encodeURIComponent(message)}`);
    }
  }

  @Post(':id/revoke-sessions')
  async revokeSessions(
    @Param('id') id: string,
    @Res() res: Response,
  ): Promise<void> {
    try {
      await this.usersService.revokeSessions(id);
      res.redirect(
        302,
        `/spadmin/users?flash=${encodeURIComponent('تمام نشست‌های فعال کاربر با موفقیت لغو شدند.')}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'لغو نشست‌ها ناموفق بود.';
      res.redirect(302, `/spadmin/users?error=${encodeURIComponent(message)}`);
    }
  }

  @Post(':id/delete')
  async deleteUser(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    try {
      await this.usersService.delete(id, req.adminUser?.id ?? null);
      res.redirect(
        302,
        `/spadmin/users?flash=${encodeURIComponent('کاربر با موفقیت حذف شد.')}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'حذف کاربر ناموفق بود.';
      res.redirect(302, `/spadmin/users?error=${encodeURIComponent(message)}`);
    }
  }

  private asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  private parseBoolean(value: unknown): boolean {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      return normalized === '1' || normalized === 'on' || normalized === 'true';
    }
    if (Array.isArray(value)) {
      return value.some((item) => this.parseBoolean(item));
    }
    return false;
  }

  private formatJalali(date: Date | null | undefined): string {
    if (!date) return '—';
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return '—';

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
      const month = String(j.month + 1).padStart(2, '0');
      const day = String(j.date).padStart(2, '0');
      const hours = String(d.getHours()).padStart(2, '0');
      const minutes = String(d.getMinutes()).padStart(2, '0');
      return `${j.year}/${month}/${day} ${hours}:${minutes}`;
    }

    return d.toLocaleString('fa-IR');
  }
}
