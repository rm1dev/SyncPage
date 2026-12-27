import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminRole } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AdminAuthService } from './admin-auth.service';
import { hashPassword, hashSessionToken } from './password.util';

describe('AdminAuthService', () => {
  const adminToken = 'test-bootstrap-token-123';

  function makeService() {
    const adminUserCount = jest.fn<Promise<number>, [unknown]>();
    const adminUserFindUnique = jest.fn();
    const adminUserCreate = jest.fn();
    const adminUserUpdate = jest.fn();
    const adminSessionCreate = jest.fn();
    const adminSessionFindUnique = jest.fn();
    const adminSessionDeleteMany = jest.fn();

    const tx = {
      adminUser: {
        count: adminUserCount,
        create: adminUserCreate,
      },
      adminSession: {
        create: adminSessionCreate,
      },
    };

    const transaction = jest.fn((arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (client: typeof tx) => Promise<unknown>)(tx);
      }
      return Promise.all(arg as Promise<unknown>[]);
    });

    const prismaMock = {
      adminUser: {
        count: adminUserCount,
        findUnique: adminUserFindUnique,
        create: adminUserCreate,
        update: adminUserUpdate,
      },
      adminSession: {
        create: adminSessionCreate,
        findUnique: adminSessionFindUnique,
        deleteMany: adminSessionDeleteMany,
      },
      $transaction: transaction,
    };

    const configMock = {
      get: jest.fn((key: string) =>
        key === 'adminToken' ? adminToken : undefined,
      ),
    };

    const service = new AdminAuthService(
      prismaMock as unknown as PrismaService,
      configMock as unknown as ConfigService,
    );

    return {
      service,
      adminUserCount,
      adminUserFindUnique,
      adminUserCreate,
      adminUserUpdate,
      adminSessionCreate,
      adminSessionFindUnique,
      adminSessionDeleteMany,
    };
  }

  it('creates initial SUPER_ADMIN and session during one-time setup', async () => {
    const { service, adminUserCount, adminUserCreate, adminSessionCreate } =
      makeService();
    adminUserCount.mockResolvedValue(0);
    adminUserCreate.mockResolvedValue({
      id: 'super-1',
      username: 'root.admin',
      displayName: 'مدیر ارشد',
      role: AdminRole.SUPER_ADMIN,
      permissions: [],
      isActive: true,
    });
    adminSessionCreate.mockResolvedValue({ id: 'sess-1' });

    const result = await service.setupInitialSuperAdmin({
      adminToken,
      username: '  Root.Admin ',
      displayName: 'مدیر ارشد',
      password: 'StrongPassword1',
      confirmPassword: 'StrongPassword1',
      ip: '127.0.0.1',
      userAgent: 'Jest',
    });

    expect(result.principal).toEqual({
      kind: 'session',
      id: 'super-1',
      username: 'root.admin',
      displayName: 'مدیر ارشد',
      role: AdminRole.SUPER_ADMIN,
      permissions: [],
    });
    expect(result.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(adminSessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        data: expect.objectContaining({
          userId: 'super-1',
          tokenHash: hashSessionToken(result.sessionToken),
        }),
      }),
    );
  });

  it('blocks setup with ForbiddenException after a SUPER_ADMIN already exists', async () => {
    const { service, adminUserCount, adminUserCreate } = makeService();
    adminUserCount.mockResolvedValue(1);

    await expect(
      service.setupInitialSuperAdmin({
        adminToken,
        username: 'secondadmin',
        displayName: 'دوم',
        password: 'StrongPassword1',
        confirmPassword: 'StrongPassword1',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(adminUserCreate).not.toHaveBeenCalled();
  });

  it('rejects setup with invalid ADMIN_TOKEN, username, or mismatched password', async () => {
    const { service } = makeService();

    await expect(
      service.setupInitialSuperAdmin({
        adminToken: 'wrong-token',
        username: 'admin1',
        displayName: 'مدیر',
        password: 'StrongPassword1',
        confirmPassword: 'StrongPassword1',
      }),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      service.setupInitialSuperAdmin({
        adminToken,
        username: 'ab',
        displayName: 'مدیر',
        password: 'StrongPassword1',
        confirmPassword: 'StrongPassword1',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.setupInitialSuperAdmin({
        adminToken,
        username: 'admin1',
        displayName: 'مدیر',
        password: 'StrongPassword1',
        confirmPassword: 'DifferentPassword1',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('logs in an active user, rejects wrong password and inactive user', async () => {
    const {
      service,
      adminUserFindUnique,
      adminUserUpdate,
      adminSessionCreate,
    } = makeService();
    const passwordHash = await hashPassword('CorrectPass123');

    adminUserFindUnique.mockResolvedValue({
      id: 'u-1',
      username: 'finance',
      displayName: 'مالی',
      passwordHash,
      role: AdminRole.USER,
      permissions: ['payments:view'],
      isActive: true,
    });
    adminUserUpdate.mockResolvedValue({});
    adminSessionCreate.mockResolvedValue({});

    const loginRes = await service.login({
      username: 'Finance',
      password: 'CorrectPass123',
      ip: '10.0.0.1',
      userAgent: 'Browser',
    });
    expect(loginRes.principal.username).toBe('finance');
    expect(loginRes.principal.permissions).toEqual(['payments:view']);
    expect(adminUserUpdate).toHaveBeenCalled();
    expect(adminSessionCreate).toHaveBeenCalled();

    await expect(
      service.login({
        username: 'finance',
        password: 'WrongPassword',
        ip: '10.0.0.1',
      }),
    ).rejects.toThrow(UnauthorizedException);

    adminUserFindUnique.mockResolvedValue({
      id: 'u-1',
      username: 'finance',
      displayName: 'مالی',
      passwordHash,
      role: AdminRole.USER,
      permissions: ['payments:view'],
      isActive: false,
    });
    await expect(
      service.login({
        username: 'finance',
        password: 'CorrectPass123',
        ip: '10.0.0.2',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rate limits after 10 failed attempts and clears counter on success', async () => {
    const {
      service,
      adminUserFindUnique,
      adminUserUpdate,
      adminSessionCreate,
    } = makeService();
    const passwordHash = await hashPassword('ValidPass123');

    adminUserFindUnique.mockResolvedValue({
      id: 'u-1',
      username: 'staff',
      displayName: 'کارمند',
      passwordHash,
      role: AdminRole.USER,
      permissions: [],
      isActive: true,
    });
    adminUserUpdate.mockResolvedValue({});
    adminSessionCreate.mockResolvedValue({});

    // 9 failures then 1 success clears the window
    for (let i = 0; i < 9; i++) {
      await expect(
        service.login({
          username: 'staff',
          password: 'wrong',
          ip: '192.168.1.10',
        }),
      ).rejects.toThrow(UnauthorizedException);
    }

    await expect(
      service.login({
        username: 'staff',
        password: 'ValidPass123',
        ip: '192.168.1.10',
      }),
    ).resolves.toBeDefined();

    // 10 consecutive failures trigger rate limit message
    for (let i = 0; i < 10; i++) {
      await expect(
        service.login({
          username: 'staff',
          password: 'wrong',
          ip: '192.168.1.10',
        }),
      ).rejects.toThrow('نام کاربری یا رمز عبور اشتباه است.');
    }

    await expect(
      service.login({
        username: 'staff',
        password: 'ValidPass123',
        ip: '192.168.1.10',
      }),
    ).rejects.toThrow('تعداد تلاش‌های ناموفق بیش از حد مجاز است.');
  });

  it('authenticates only valid, non-expired sessions of active users', async () => {
    const { service, adminSessionFindUnique } = makeService();
    const rawToken = 'raw-session-token';

    adminSessionFindUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'u-1',
        username: 'alice',
        displayName: 'آلیس',
        role: AdminRole.USER,
        permissions: ['payments:view'],
        isActive: true,
      },
    });
    await expect(service.authenticateSessionToken(rawToken)).resolves.toEqual({
      kind: 'session',
      id: 'u-1',
      username: 'alice',
      displayName: 'آلیس',
      role: AdminRole.USER,
      permissions: ['payments:view'],
    });

    adminSessionFindUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() - 1000),
      user: {
        id: 'u-1',
        username: 'alice',
        displayName: 'آلیس',
        role: AdminRole.USER,
        permissions: ['payments:view'],
        isActive: true,
      },
    });
    await expect(
      service.authenticateSessionToken(rawToken),
    ).resolves.toBeNull();

    adminSessionFindUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'u-1',
        username: 'alice',
        displayName: 'آلیس',
        role: AdminRole.USER,
        permissions: ['payments:view'],
        isActive: false,
      },
    });
    await expect(
      service.authenticateSessionToken(rawToken),
    ).resolves.toBeNull();
  });
});
