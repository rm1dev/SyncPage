import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { AdminTokenGuard } from '../../common/guards/admin-token.guard';
import { AdminPrincipal, SESSION_COOKIE_NAME } from './admin-auth.types';
import { AdminAuthService } from './admin-auth.service';
import { AdminPermission } from './admin-permissions';
import {
  ALLOW_ANY_ADMIN_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from './require-permissions.decorator';

function makeContext(req: Partial<Request>, res: Partial<Response>) {
  const handler = () => undefined;
  class DummyController {}
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
    getHandler: () => handler,
    getClass: () => DummyController,
  };
  return ctx as unknown as ExecutionContext;
}

describe('AdminTokenGuard', () => {
  const apiToken = 'super-secret-api-token';

  function setup(options?: {
    required?: AdminPermission[];
    allowAny?: boolean;
    sessionPrincipal?: AdminPrincipal | null;
  }) {
    const verifyAdminToken = jest.fn(
      (candidate: string | undefined | null) => candidate === apiToken,
    );
    const authenticateSessionToken = jest
      .fn<Promise<AdminPrincipal | null>, [string | undefined | null]>()
      .mockResolvedValue(options?.sessionPrincipal ?? null);
    const getAllAndOverride = jest.fn((key: string) => {
      if (key === ALLOW_ANY_ADMIN_KEY) return options?.allowAny ?? false;
      if (key === REQUIRED_PERMISSIONS_KEY) return options?.required;
      return undefined;
    });
    const configGet = jest.fn().mockReturnValue(apiToken);

    const guard = new AdminTokenGuard(
      { get: configGet } as unknown as ConfigService,
      { getAllAndOverride } as unknown as Reflector,
      {
        verifyAdminToken,
        authenticateSessionToken,
      } as unknown as AdminAuthService,
    );

    const req: Partial<Request> = { headers: {}, query: {} };
    const res: Partial<Response> = { locals: {} };

    return {
      guard,
      req,
      res,
      verifyAdminToken,
      authenticateSessionToken,
    };
  }

  it('allows valid x-admin-token header as SUPER_ADMIN api_token', async () => {
    const { guard, req, res, verifyAdminToken } = setup();
    req.headers = { 'x-admin-token': apiToken };

    await expect(guard.canActivate(makeContext(req, res))).resolves.toBe(true);
    expect(verifyAdminToken).toHaveBeenCalledWith(apiToken);
    expect(req.adminUser?.kind).toBe('api_token');
    expect(req.adminUser?.role).toBe('SUPER_ADMIN');
    expect((res.locals as Record<string, unknown>).can).toMatchObject({
      isSuperAdmin: true,
      paymentsLeadInfo: true,
      usersManage: true,
    });
  });

  it('allows valid Authorization Bearer header as SUPER_ADMIN api_token', async () => {
    const { guard, req, res } = setup();
    req.headers = { authorization: `Bearer ${apiToken}` };

    await expect(guard.canActivate(makeContext(req, res))).resolves.toBe(true);
    expect(req.adminUser?.role).toBe('SUPER_ADMIN');
    expect(req.adminUser?.kind).toBe('api_token');
  });

  it('rejects legacy admin_token cookie and ?token= query parameter', async () => {
    const { guard, req, res, verifyAdminToken, authenticateSessionToken } =
      setup();
    req.headers = { cookie: `admin_token=${apiToken}` };
    req.query = { token: apiToken };

    await expect(guard.canActivate(makeContext(req, res))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(verifyAdminToken).not.toHaveBeenCalled();
    expect(authenticateSessionToken).not.toHaveBeenCalled();
  });

  it('rejects missing, expired, or inactive session with UnauthorizedException', async () => {
    const { guard, req, res, authenticateSessionToken } = setup({
      sessionPrincipal: null,
    });
    req.headers = { cookie: `${SESSION_COOKIE_NAME}=expired-token` };

    await expect(guard.canActivate(makeContext(req, res))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(authenticateSessionToken).toHaveBeenCalledWith('expired-token');
  });

  it('allows SUPER_ADMIN session on any route including undecorated routes', async () => {
    const { guard, req, res } = setup({
      sessionPrincipal: {
        kind: 'session',
        id: 'u-1',
        username: 'boss',
        displayName: 'مدیر',
        role: 'SUPER_ADMIN',
        permissions: [],
      },
    });
    req.headers = { cookie: `${SESSION_COOKIE_NAME}=valid-super-token` };

    await expect(guard.canActivate(makeContext(req, res))).resolves.toBe(true);
    expect((res.locals as Record<string, unknown>).can).toMatchObject({
      isSuperAdmin: true,
      paymentsView: true,
      paymentsExport: true,
      paymentsLeadInfo: true,
      usersManage: true,
    });
  });

  it('denies USER on undecorated route (Default-Deny) while attaching req.adminUser and res.locals', async () => {
    const userPrincipal: AdminPrincipal = {
      kind: 'session',
      id: 'u-2',
      username: 'accountant',
      displayName: 'حسابدار',
      role: 'USER',
      permissions: [AdminPermission.PAYMENTS_VIEW],
    };
    const { guard, req, res } = setup({ sessionPrincipal: userPrincipal });
    req.headers = { cookie: `${SESSION_COOKIE_NAME}=user-token` };

    await expect(guard.canActivate(makeContext(req, res))).rejects.toThrow(
      ForbiddenException,
    );
    expect(req.adminUser).toEqual(userPrincipal);
    expect((res.locals as Record<string, unknown>).can).toMatchObject({
      isSuperAdmin: false,
      paymentsView: true,
      paymentsExport: false,
      paymentsLeadInfo: false,
      usersManage: false,
    });
  });

  it('enforces isolation between payments:view and payments:export', async () => {
    const viewOnlyUser: AdminPrincipal = {
      kind: 'session',
      id: 'u-3',
      username: 'viewer',
      displayName: 'بیننده',
      role: 'USER',
      permissions: [AdminPermission.PAYMENTS_VIEW],
    };

    const viewCtx = setup({
      sessionPrincipal: viewOnlyUser,
      required: [AdminPermission.PAYMENTS_VIEW],
    });
    viewCtx.req.headers = { cookie: `${SESSION_COOKIE_NAME}=view-token` };
    await expect(
      viewCtx.guard.canActivate(makeContext(viewCtx.req, viewCtx.res)),
    ).resolves.toBe(true);

    const exportCtx = setup({
      sessionPrincipal: viewOnlyUser,
      required: [AdminPermission.PAYMENTS_EXPORT],
    });
    exportCtx.req.headers = { cookie: `${SESSION_COOKIE_NAME}=view-token` };
    await expect(
      exportCtx.guard.canActivate(makeContext(exportCtx.req, exportCtx.res)),
    ).rejects.toThrow(ForbiddenException);

    const exportOnlyCtx = setup({
      sessionPrincipal: {
        ...viewOnlyUser,
        permissions: [AdminPermission.PAYMENTS_EXPORT],
      },
      required: [AdminPermission.PAYMENTS_EXPORT],
    });
    exportOnlyCtx.req.headers = {
      cookie: `${SESSION_COOKIE_NAME}=export-token`,
    };
    await expect(
      exportOnlyCtx.guard.canActivate(
        makeContext(exportOnlyCtx.req, exportOnlyCtx.res),
      ),
    ).resolves.toBe(true);
  });

  it('allows authenticated USER with no permissions on @AllowAnyAdmin routes', async () => {
    const noPermUser: AdminPrincipal = {
      kind: 'session',
      id: 'u-4',
      username: 'newbie',
      displayName: 'کاربر جدید',
      role: 'USER',
      permissions: [],
    };
    const { guard, req, res } = setup({
      sessionPrincipal: noPermUser,
      allowAny: true,
    });
    req.headers = { cookie: `${SESSION_COOKIE_NAME}=no-perm-token` };

    await expect(guard.canActivate(makeContext(req, res))).resolves.toBe(true);
    expect((res.locals as Record<string, unknown>).defaultLandingPath).toBe(
      '/spadmin/no-access',
    );
  });
});
