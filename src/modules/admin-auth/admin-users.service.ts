import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminRole } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { MIN_PASSWORD_LENGTH, USERNAME_REGEX } from './admin-auth.types';
import { normalizePermissions } from './admin-permissions';
import { hashPassword } from './password.util';

const MAX_DISPLAY_NAME_LENGTH = 80;

const SAFE_USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  role: true,
  permissions: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface SafeAdminUser {
  id: string;
  username: string;
  displayName: string;
  role: AdminRole;
  permissions: string[];
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SafeAdminUserWithSessions extends SafeAdminUser {
  activeSessionsCount: number;
}

export interface CreateAdminUserInput {
  username: string;
  displayName: string;
  password: string;
  confirmPassword: string;
  role: string;
  permissions?: unknown;
  isActive?: boolean;
}

export interface UpdateAdminUserInput {
  displayName: string;
  role: string;
  permissions?: unknown;
  isActive: boolean;
}

export interface ResetPasswordInput {
  password: string;
  confirmPassword: string;
}

@Injectable()
export class AdminUsersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<SafeAdminUserWithSessions[]> {
    const now = new Date();
    const rows = await this.prisma.adminUser.findMany({
      orderBy: [{ role: 'asc' }, { createdAt: 'desc' }],
      select: {
        ...SAFE_USER_SELECT,
        _count: {
          select: {
            sessions: {
              where: { expiresAt: { gt: now } },
            },
          },
        },
      },
    });

    return rows.map(({ _count, ...user }) => ({
      ...user,
      activeSessionsCount: _count.sessions,
    }));
  }

  async getById(id: string): Promise<SafeAdminUser> {
    const user = await this.prisma.adminUser.findUnique({
      where: { id },
      select: SAFE_USER_SELECT,
    });
    if (!user) {
      throw new NotFoundException('کاربر پیدا نشد.');
    }
    return user;
  }

  async create(input: CreateAdminUserInput): Promise<SafeAdminUser> {
    const username = (input.username || '').trim().toLowerCase();
    if (!USERNAME_REGEX.test(username)) {
      throw new BadRequestException(
        'نام کاربری باید بین ۳ تا ۳۲ کاراکتر و شامل حروف انگلیسی کوچک، عدد، نقطه، خط تیره یا زیرخط باشد.',
      );
    }

    const displayName = this.validateDisplayName(input.displayName);
    this.validatePasswordPair(input.password, input.confirmPassword);
    const role = this.parseRole(input.role);

    const existing = await this.prisma.adminUser.findUnique({
      where: { username },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('این نام کاربری قبلاً ثبت شده است.');
    }

    const permissions =
      role === AdminRole.SUPER_ADMIN
        ? []
        : normalizePermissions(input.permissions);
    const passwordHash = await hashPassword(input.password);

    return this.prisma.adminUser.create({
      data: {
        username,
        displayName,
        passwordHash,
        role,
        permissions,
        isActive: input.isActive !== false,
      },
      select: SAFE_USER_SELECT,
    });
  }

  async update(
    id: string,
    input: UpdateAdminUserInput,
    actorId: string | null,
  ): Promise<SafeAdminUser> {
    const existing = await this.getById(id);
    const displayName = this.validateDisplayName(input.displayName);
    const role = this.parseRole(input.role);
    const isActive = Boolean(input.isActive);

    const isDemoting =
      existing.role === AdminRole.SUPER_ADMIN && role !== AdminRole.SUPER_ADMIN;
    const isDeactivating = existing.isActive && !isActive;

    if (actorId && actorId === id) {
      if (isDemoting) {
        throw new BadRequestException(
          'نمی‌توانید نقش کاربری خودتان را از مدیر ارشد کاهش دهید.',
        );
      }
      if (isDeactivating) {
        throw new BadRequestException(
          'نمی‌توانید حساب کاربری خودتان را غیرفعال کنید.',
        );
      }
    }

    if (
      existing.role === AdminRole.SUPER_ADMIN &&
      existing.isActive &&
      (isDemoting || isDeactivating)
    ) {
      await this.ensureAnotherActiveSuperAdmin(id);
    }

    const permissions =
      role === AdminRole.SUPER_ADMIN
        ? []
        : normalizePermissions(input.permissions);

    const updated = await this.prisma.adminUser.update({
      where: { id },
      data: {
        displayName,
        role,
        permissions,
        isActive,
      },
      select: SAFE_USER_SELECT,
    });

    if (!isActive) {
      await this.prisma.adminSession.deleteMany({ where: { userId: id } });
    }

    return updated;
  }

  async resetPassword(id: string, input: ResetPasswordInput): Promise<void> {
    await this.getById(id);
    this.validatePasswordPair(input.password, input.confirmPassword);
    const passwordHash = await hashPassword(input.password);

    await this.prisma.$transaction([
      this.prisma.adminUser.update({
        where: { id },
        data: { passwordHash },
      }),
      this.prisma.adminSession.deleteMany({ where: { userId: id } }),
    ]);
  }

  async toggleActive(
    id: string,
    actorId: string | null,
  ): Promise<SafeAdminUser> {
    const existing = await this.getById(id);
    const nextActive = !existing.isActive;

    if (!nextActive) {
      if (actorId && actorId === id) {
        throw new BadRequestException(
          'نمی‌توانید حساب کاربری خودتان را غیرفعال کنید.',
        );
      }
      if (existing.role === AdminRole.SUPER_ADMIN && existing.isActive) {
        await this.ensureAnotherActiveSuperAdmin(id);
      }
    }

    const updated = await this.prisma.adminUser.update({
      where: { id },
      data: { isActive: nextActive },
      select: SAFE_USER_SELECT,
    });

    if (!nextActive) {
      await this.prisma.adminSession.deleteMany({ where: { userId: id } });
    }

    return updated;
  }

  async revokeSessions(id: string): Promise<number> {
    await this.getById(id);
    const result = await this.prisma.adminSession.deleteMany({
      where: { userId: id },
    });
    return result.count;
  }

  async delete(id: string, actorId: string | null): Promise<void> {
    const existing = await this.getById(id);

    if (actorId && actorId === id) {
      throw new BadRequestException(
        'نمی‌توانید حساب کاربری خودتان را حذف کنید.',
      );
    }

    if (existing.role === AdminRole.SUPER_ADMIN && existing.isActive) {
      await this.ensureAnotherActiveSuperAdmin(id);
    }

    await this.prisma.adminUser.delete({ where: { id } });
  }

  private async ensureAnotherActiveSuperAdmin(
    excludedUserId: string,
  ): Promise<void> {
    const remaining = await this.prisma.adminUser.count({
      where: {
        role: AdminRole.SUPER_ADMIN,
        isActive: true,
        id: { not: excludedUserId },
      },
    });
    if (remaining === 0) {
      throw new BadRequestException(
        'حداقل یک مدیر ارشد فعال باید در سیستم باقی بماند.',
      );
    }
  }

  private validateDisplayName(raw: string): string {
    const displayName = (raw || '').trim();
    if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
      throw new BadRequestException(
        'نام نمایشی الزامی است و حداکثر باید ۸۰ کاراکتر باشد.',
      );
    }
    return displayName;
  }

  private validatePasswordPair(
    password: string,
    confirmPassword: string,
  ): void {
    const pwd = typeof password === 'string' ? password : '';
    const confirm = typeof confirmPassword === 'string' ? confirmPassword : '';
    if (pwd.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestException('رمز عبور باید حداقل ۸ کاراکتر باشد.');
    }
    if (pwd !== confirm) {
      throw new BadRequestException('رمز عبور و تکرار آن مطابقت ندارند.');
    }
  }

  private parseRole(raw: string): AdminRole {
    if (raw === AdminRole.SUPER_ADMIN) return AdminRole.SUPER_ADMIN;
    if (raw === AdminRole.USER || !raw) return AdminRole.USER;
    throw new BadRequestException('نقش کاربری نامعتبر است.');
  }
}
