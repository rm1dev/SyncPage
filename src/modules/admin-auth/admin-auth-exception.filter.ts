import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { isMaster } from '../../config/role';
import { SESSION_COOKIE_NAME, sanitizeNextPath } from './admin-auth.types';
import { AdminAuthService } from './admin-auth.service';
import { attachAdminLocals, getDefaultLandingPath } from './admin-permissions';

type AuthException = UnauthorizedException | ForbiddenException;

@Catch(UnauthorizedException, ForbiddenException)
export class AdminAuthExceptionFilter implements ExceptionFilter {
  constructor(private readonly adminAuth: AdminAuthService) {}

  async catch(exception: AuthException, host: ArgumentsHost): Promise<void> {
    if (host.getType() !== 'http') {
      throw exception;
    }

    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    const status = exception.getStatus();

    if (this.shouldReturnJson(req)) {
      res.status(status).json(this.buildJsonBody(exception, status));
      return;
    }

    if (exception instanceof UnauthorizedException) {
      res.clearCookie(SESSION_COOKIE_NAME, { path: '/spadmin' });
      const hasSuperAdmin = await this.adminAuth.hasSuperAdmin();
      if (!hasSuperAdmin) {
        res.redirect(302, '/spadmin/setup');
        return;
      }

      const safeNext =
        req.method === 'GET' ? sanitizeNextPath(req.originalUrl) : undefined;
      if (safeNext && safeNext !== '/spadmin') {
        res.redirect(
          302,
          `/spadmin/login?next=${encodeURIComponent(safeNext)}`,
        );
        return;
      }
      res.redirect(302, '/spadmin/login');
      return;
    }

    attachAdminLocals(res, req.adminUser ?? null);
    const defaultLandingPath = getDefaultLandingPath(req.adminUser ?? null);
    const message =
      this.extractMessage(exception) || 'شما مجوز دسترسی به این بخش را ندارید.';

    res.status(403).render('admin/forbidden', {
      layout: 'main',
      title: 'عدم دسترسی',
      active: 'forbidden',
      message,
      noAccessiblePages: defaultLandingPath === '/spadmin/no-access',
      defaultLandingPath,
    });
  }

  private shouldReturnJson(req: Request): boolean {
    if (!isMaster()) return true;
    const rawPath = (req.originalUrl || req.path || '').split('?')[0] ?? '';
    if (
      rawPath.startsWith('/api/') ||
      rawPath === '/api' ||
      rawPath.startsWith('/spadmin/api/') ||
      rawPath.includes('/api/')
    ) {
      return true;
    }
    if (!rawPath.startsWith('/spadmin')) {
      return true;
    }
    if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest') {
      return true;
    }
    const accept =
      typeof req.headers.accept === 'string' ? req.headers.accept : '';
    if (accept.includes('application/json') && !accept.includes('text/html')) {
      return true;
    }
    return false;
  }

  private buildJsonBody(
    exception: AuthException,
    status: number,
  ): { statusCode: number; message: string | string[]; error: string } {
    const response = exception.getResponse();
    if (typeof response === 'object' && response !== null) {
      const record = response as Record<string, unknown>;
      const rawMessage = record.message;
      const message =
        typeof rawMessage === 'string' || Array.isArray(rawMessage)
          ? (rawMessage as string | string[])
          : exception.message;
      const error =
        typeof record.error === 'string'
          ? record.error
          : status === 403
            ? 'Forbidden'
            : 'Unauthorized';
      return { statusCode: status, message, error };
    }
    return {
      statusCode: status,
      message: typeof response === 'string' ? response : exception.message,
      error: status === 403 ? 'Forbidden' : 'Unauthorized',
    };
  }

  private extractMessage(exception: AuthException): string {
    const response = exception.getResponse();
    if (typeof response === 'string') return response;
    if (typeof response === 'object' && response !== null) {
      const raw = (response as Record<string, unknown>).message;
      if (typeof raw === 'string') return raw;
      if (Array.isArray(raw) && raw.length > 0) return String(raw[0]);
    }
    return exception.message;
  }
}
