import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AdminRole } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AdminUsersService } from './admin-users.service';

describe('AdminUsersService', () => {
  function makeService() {
    const findMany = jest.fn();
    const findUnique = jest.fn();
    const count = jest.fn<Promise<number>, [unknown]>();
    const create = jest.fn();
    const update = jest.fn();
    const remove = jest.fn();
    const deleteManySessions = jest.fn();

    const transaction = jest.fn((ops: Promise<unknown>[]) => Promise.all(ops));

    const prismaMock = {
      adminUser: {
        findMany,
        findUnique,
        count,
        create,
        update,
        delete: remove,
      },
      adminSession: {
        deleteMany: deleteManySessions,
      },
      $transaction: transaction,
    };

    const service = new AdminUsersService(
      prismaMock as unknown as PrismaService,
    );

    return {
      service,
      findMany,
      findUnique,
      count,
      create,
      update,
      remove,
      deleteManySessions,
    };
  }

  it('creates users with whitelisted permissions and empty permissions for SUPER_ADMIN', async () => {
    const { service, findUnique, create } = makeService();
    findUnique.mockResolvedValue(null);
    create.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: 'new-1',
        username: args.data.username,
        displayName: args.data.displayName,
        role: args.data.role,
        permissions: args.data.permissions,
        isActive: args.data.isActive,
        lastLoginAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    );

    const user = await service.create({
      username: 'Accountant_1',
      displayName: 'حسابدار',
      password: 'Password123',
      confirmPassword: 'Password123',
      role: AdminRole.USER,
      permissions: ['payments:view', 'unknown:perm', 'payments:view'],
      isActive: true,
    });

    expect(user.username).toBe('accountant_1');
    expect(user.permissions).toEqual(['payments:view']);
    expect(user).not.toHaveProperty('passwordHash');

    const superUser = await service.create({
      username: 'second.super',
      displayName: 'مدیر دوم',
      password: 'Password123',
      confirmPassword: 'Password123',
      role: AdminRole.SUPER_ADMIN,
      permissions: ['payments:view', 'payments:export'],
      isActive: true,
    });

    expect(superUser.permissions).toEqual([]);
  });

  it('rejects duplicate username, invalid username, and invalid password pair', async () => {
    const { service, findUnique } = makeService();

    await expect(
      service.create({
        username: 'Bad Name!',
        displayName: 'تست',
        password: 'Password123',
        confirmPassword: 'Password123',
        role: AdminRole.USER,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create({
        username: 'validuser',
        displayName: 'تست',
        password: 'short',
        confirmPassword: 'short',
        role: AdminRole.USER,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create({
        username: 'validuser',
        displayName: 'تست',
        password: 'Password123',
        confirmPassword: 'Password456',
        role: AdminRole.USER,
      }),
    ).rejects.toThrow(BadRequestException);

    findUnique.mockResolvedValue({ id: 'existing-id' });
    await expect(
      service.create({
        username: 'validuser',
        displayName: 'تست',
        password: 'Password123',
        confirmPassword: 'Password123',
        role: AdminRole.USER,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('prevents self-demotion, self-deactivation, and removing last active SUPER_ADMIN', async () => {
    const { service, findUnique, count, update, remove, deleteManySessions } =
      makeService();
    const superUser = {
      id: 'super-1',
      username: 'root',
      displayName: 'مدیر ارشد',
      role: AdminRole.SUPER_ADMIN,
      permissions: [],
      isActive: true,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    findUnique.mockResolvedValue(superUser);
    count.mockResolvedValue(0);

    await expect(
      service.update(
        'super-1',
        {
          displayName: 'مدیر ارشد',
          role: AdminRole.USER,
          permissions: [],
          isActive: true,
        },
        'super-1',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.update(
        'super-1',
        {
          displayName: 'مدیر ارشد',
          role: AdminRole.SUPER_ADMIN,
          permissions: [],
          isActive: false,
        },
        'super-1',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.update(
        'super-1',
        {
          displayName: 'مدیر ارشد',
          role: AdminRole.USER,
          permissions: [],
          isActive: true,
        },
        'other-super',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(service.toggleActive('super-1', 'super-1')).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.toggleActive('super-1', 'other-super'),
    ).rejects.toThrow(BadRequestException);

    await expect(service.delete('super-1', 'super-1')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.delete('super-1', 'other-super')).rejects.toThrow(
      BadRequestException,
    );

    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(deleteManySessions).not.toHaveBeenCalled();
  });

  it('revokes sessions on deactivation and password reset', async () => {
    const { service, findUnique, update, deleteManySessions } = makeService();
    const normalUser = {
      id: 'user-1',
      username: 'finance',
      displayName: 'مالی',
      role: AdminRole.USER,
      permissions: ['payments:view'],
      isActive: true,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    findUnique.mockResolvedValue(normalUser);
    update.mockResolvedValue({ ...normalUser, isActive: false });
    deleteManySessions.mockResolvedValue({ count: 2 });

    await service.update(
      'user-1',
      {
        displayName: 'مالی',
        role: AdminRole.USER,
        permissions: ['payments:view'],
        isActive: false,
      },
      'super-1',
    );
    expect(deleteManySessions).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });

    deleteManySessions.mockClear();
    await service.resetPassword('user-1', {
      password: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        data: expect.objectContaining({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          passwordHash: expect.stringMatching(/^scrypt\$/),
        }),
      }),
    );
    expect(deleteManySessions).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });

    deleteManySessions.mockClear();
    await service.toggleActive('user-1', 'super-1');
    expect(deleteManySessions).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });
  });

  it('throws NotFoundException when user does not exist', async () => {
    const { service, findUnique } = makeService();
    findUnique.mockResolvedValue(null);

    await expect(service.getById('missing')).rejects.toThrow(NotFoundException);
  });
});
