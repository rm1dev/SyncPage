import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import {
  AdminPrincipal,
  SESSION_COOKIE_NAME,
} from '../../modules/admin-auth/admin-auth.types';
import { AdminAuthService } from '../../modules/admin-auth/admin-auth.service';
import {
  AdminPermission,
  attachAdminLocals,
} from '../../modules/admin-auth/admin-permissions';
import { parseCookie } from '../../modules/admin-auth/password.util';
import {
  ALLOW_ANY_ADMIN_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../../modules/admin-auth/require-permissions.decorator';

@Injectable()
export class AdminTokenGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
    private readonly adminAuth: AdminAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    let principal: AdminPrincipal | null = null;

    const headerToken = this.extractHeaderToken(req);
    if (headerToken && this.adminAuth.verifyAdminToken(headerToken)) {
      principal = {
        kind: 'api_token',
        id: null,
        username: 'api-token',
        displayName: 'توکن API',
        role: 'SUPER_ADMIN',
        permissions: [],
      };
    } else {
      const sessionToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
      if (sessionToken) {
        principal = await this.adminAuth.authenticateSessionToken(sessionToken);
      }
    }

    if (!principal) {
      throw new UnauthorizedException('احراز هویت الزامی است');
    }

    req.adminUser = principal;
    attachAdminLocals(res, principal);

    if (principal.role === 'SUPER_ADMIN') {
      return true;
    }

    const targets = [context.getHandler(), context.getClass()];
    const allowAny = this.reflector.getAllAndOverride<boolean>(
      ALLOW_ANY_ADMIN_KEY,
      targets,
    );
    if (allowAny) {
      return true;
    }

    const required = this.reflector.getAllAndOverride<AdminPermission[]>(
      REQUIRED_PERMISSIONS_KEY,
      targets,
    );
    if (
      !required ||
      required.length === 0 ||
      !required.every((perm) => principal.permissions.includes(perm))
    ) {
      throw new ForbiddenException('شما مجوز دسترسی به این بخش را ندارید.');
    }

    return true;
  }

  private extractHeaderToken(req: Request): string | undefined {
    const xAdminToken = req.headers['x-admin-token'];
    if (typeof xAdminToken === 'string' && xAdminToken.trim()) {
      return xAdminToken.trim();
    }
    if (
      Array.isArray(xAdminToken) &&
      typeof xAdminToken[0] === 'string' &&
      xAdminToken[0].trim()
    ) {
      return xAdminToken[0].trim();
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match?.[1]?.trim()) {
        return match[1].trim();
      }
    }

    return undefined;
  }
}
