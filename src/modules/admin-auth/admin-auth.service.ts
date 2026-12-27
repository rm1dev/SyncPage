import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminRole } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  AdminPrincipal,
  MIN_PASSWORD_LENGTH,
  SESSION_TTL_MS,
  USERNAME_REGEX,
} from './admin-auth.types';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  timingSafeStringEqual,
  verifyPassword,
} from './password.util';

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 10;
const RATE_LIMIT_PRUNE_THRESHOLD = 1000;
const MAX_DISPLAY_NAME_LENGTH = 80;
const MAX_USER_AGENT_LENGTH = 512;

export interface SetupInitialSuperAdminInput {
  adminToken: string;
  username: string;
  displayName: string;
  password: string;
  confirmPassword: string;
  ip?: string | null;
  userAgent?: string | null;
}

export interface LoginInput {
  username: string;
  password: string;
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuthSessionResult {
  principal: AdminPrincipal;
  sessionToken: string;
  expiresAt: Date;
}

@Injectable()
export class AdminAuthService {
  private readonly failedAttempts = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async hasSuperAdmin(): Promise<boolean> {
    const count = await this.prisma.adminUser.count({
      where: { role: AdminRole.SUPER_ADMIN },
    });
    return count > 0;
  }

  verifyAdminToken(candidate: string | undefined | null): boolean {
    if (!candidate || typeof candidate !== 'string') return false;
    const expected = this.config.get<string>('adminToken') || '';
    if (!expected) return false;
    return timingSafeStringEqual(candidate.trim(), expected);
  }

  async setupInitialSuperAdmin(
    input: SetupInitialSuperAdminInput,
  ): Promise<AuthSessionResult> {
    if (!this.verifyAdminToken(input.adminToken)) {
      throw new UnauthorizedException('توکن مدیر (ADMIN_TOKEN) نامعتبر است.');
    }

    const username = (input.username || '').trim().toLowerCase();
    if (!USERNAME_REGEX.test(username)) {
      throw new BadRequestException(
        'نام کاربری باید بین ۳ تا ۳۲ کاراکتر و شامل حروف انگلیسی کوچک، عدد، نقطه، خط تیره یا زیرخط باشد.',
      );
    }

    const displayName = (input.displayName || '').trim();
    if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
      throw new BadRequestException(
        'نام نمایشی الزامی است و حداکثر باید ۸۰ کاراکتر باشد.',
      );
    }

    const password = typeof input.password === 'string' ? input.password : '';
    const confirmPassword =
      typeof input.confirmPassword === 'string' ? input.confirmPassword : '';
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestException('رمز عبور باید حداقل ۸ کاراکتر باشد.');
    }
    if (password !== confirmPassword) {
      throw new BadRequestException('رمز عبور و تکرار آن مطابقت ندارند.');
    }

    const passwordHash = await hashPassword(password);
    const sessionToken = generateSessionToken();
    const tokenHash = hashSessionToken(sessionToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

    const user = await this.prisma.$transaction(async (tx) => {
      const existingCount = await tx.adminUser.count({
        where: { role: AdminRole.SUPER_ADMIN },
      });
      if (existingCount > 0) {
        throw new ForbiddenException('راه‌اندازی اولیه قبلاً انجام شده است.');
      }

      const created = await tx.adminUser.create({
        data: {
          username,
          displayName,
          passwordHash,
          role: AdminRole.SUPER_ADMIN,
          permissions: [],
          isActive: true,
          lastLoginAt: now,
        },
      });

      await tx.adminSession.create({
        data: {
          userId: created.id,
          tokenHash,
          expiresAt,
          ip: input.ip ? input.ip.slice(0, 128) : null,
          userAgent: input.userAgent
            ? input.userAgent.slice(0, MAX_USER_AGENT_LENGTH)
            : null,
        },
      });

      return created;
    });

    return {
      principal: {
        kind: 'session',
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        permissions: user.permissions,
      },
      sessionToken,
      expiresAt,
    };
  }

  async login(input: LoginInput): Promise<AuthSessionResult> {
    const username = (input.username || '').trim().toLowerCase();
    const ip = (input.ip || 'unknown').trim().slice(0, 128) || 'unknown';
    const ipKey = `ip:${ip}`;
    const userKey = `ip_user:${ip}:${username}`;
    const nowMs = Date.now();

    this.assertNotRateLimited(ipKey, nowMs);
    if (username) {
      this.assertNotRateLimited(userKey, nowMs);
    }

    const password = typeof input.password === 'string' ? input.password : '';
    if (!username || !password) {
      this.recordFailure(ipKey, nowMs);
      if (username) this.recordFailure(userKey, nowMs);
      throw new UnauthorizedException('نام کاربری و رمز عبور الزامی است.');
    }

    const user = await this.prisma.adminUser.findUnique({
      where: { username },
    });

    if (!user || !user.isActive) {
      this.recordFailure(ipKey, nowMs);
      this.recordFailure(userKey, nowMs);
      throw new UnauthorizedException(
        user && !user.isActive
          ? 'حساب کاربری شما غیرفعال شده است.'
          : 'نام کاربری یا رمز عبور اشتباه است.',
      );
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      this.recordFailure(ipKey, nowMs);
      this.recordFailure(userKey, nowMs);
      throw new UnauthorizedException('نام کاربری یا رمز عبور اشتباه است.');
    }

    this.failedAttempts.delete(ipKey);
    this.failedAttempts.delete(userKey);

    const sessionToken = generateSessionToken();
    const tokenHash = hashSessionToken(sessionToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

    await this.prisma.$transaction([
      this.prisma.adminUser.update({
        where: { id: user.id },
        data: { lastLoginAt: now },
      }),
      this.prisma.adminSession.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
          ip: input.ip ? input.ip.slice(0, 128) : null,
          userAgent: input.userAgent
            ? input.userAgent.slice(0, MAX_USER_AGENT_LENGTH)
            : null,
        },
      }),
    ]);

    return {
      principal: {
        kind: 'session',
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        permissions: user.permissions,
      },
      sessionToken,
      expiresAt,
    };
  }

  async authenticateSessionToken(
    rawToken: string | undefined | null,
  ): Promise<AdminPrincipal | null> {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const trimmed = rawToken.trim();
    if (!trimmed) return null;

    const tokenHash = hashSessionToken(trimmed);
    const session = await this.prisma.adminSession.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) return null;
    if (!session.user.isActive) return null;

    return {
      kind: 'session',
      id: session.user.id,
      username: session.user.username,
      displayName: session.user.displayName,
      role: session.user.role,
      permissions: session.user.permissions,
    };
  }

  async logoutByToken(rawToken: string | undefined | null): Promise<void> {
    if (!rawToken || typeof rawToken !== 'string') return;
    const trimmed = rawToken.trim();
    if (!trimmed) return;

    const tokenHash = hashSessionToken(trimmed);
    await this.prisma.adminSession.deleteMany({
      where: { tokenHash },
    });
  }

  async revokeUserSessions(userId: string): Promise<number> {
    const result = await this.prisma.adminSession.deleteMany({
      where: { userId },
    });
    return result.count;
  }

  async cleanupExpiredSessions(): Promise<number> {
    const result = await this.prisma.adminSession.deleteMany({
      where: { expiresAt: { lte: new Date() } },
    });
    return result.count;
  }

  private assertNotRateLimited(key: string, nowMs: number): void {
    const recent = this.pruneKey(key, nowMs);
    if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
      throw new UnauthorizedException(
        'تعداد تلاش‌های ناموفق بیش از حد مجاز است. لطفاً ۱۵ دقیقه دیگر مجدداً تلاش کنید.',
      );
    }
  }

  private recordFailure(key: string, nowMs: number): void {
    const recent = this.pruneKey(key, nowMs);
    recent.push(nowMs);
    this.failedAttempts.set(key, recent);
    if (this.failedAttempts.size > RATE_LIMIT_PRUNE_THRESHOLD) {
      this.pruneAll(nowMs);
    }
  }

  private pruneKey(key: string, nowMs: number): number[] {
    const entries = this.failedAttempts.get(key);
    if (!entries || entries.length === 0) return [];
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
    const recent = entries.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.failedAttempts.delete(key);
    } else if (recent.length !== entries.length) {
      this.failedAttempts.set(key, recent);
    }
    return recent;
  }

  private pruneAll(nowMs: number): void {
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
    for (const [key, timestamps] of this.failedAttempts.entries()) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.failedAttempts.delete(key);
      } else {
        this.failedAttempts.set(key, recent);
      }
    }
  }
}
