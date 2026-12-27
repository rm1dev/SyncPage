import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { AdminTokenGuard } from '../../common/guards/admin-token.guard';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  sanitizeNextPath,
} from './admin-auth.types';
import { AdminAuthService } from './admin-auth.service';
import { attachAdminLocals, getDefaultLandingPath } from './admin-permissions';
import { parseCookie } from './password.util';
import { AllowAnyAdmin } from './require-permissions.decorator';

@Controller('spadmin')
export class AdminAuthController {
  constructor(private readonly adminAuth: AdminAuthService) {}

  @Get('setup')
  async setupPage(
    @Res() res: Response,
    @Query('error') error?: string,
  ): Promise<void> {
    if (await this.adminAuth.hasSuperAdmin()) {
      res.redirect(302, '/spadmin/login');
      return;
    }

    attachAdminLocals(res, null);
    res.render('admin/setup', {
      layout: 'main',
      title: 'راه‌اندازی اولیه مدیر ارشد',
      active: 'setup',
      standaloneLayout: true,
      error,
    });
  }

  @Post('setup')
  async setupSubmit(
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (await this.adminAuth.hasSuperAdmin()) {
      this.handleSetupClosed(req, res);
      return;
    }

    try {
      const result = await this.adminAuth.setupInitialSuperAdmin({
        adminToken: body.adminToken || '',
        username: body.username || '',
        displayName: body.displayName || '',
        password: body.password || '',
        confirmPassword: body.confirmPassword || '',
        ip: this.getClientIp(req),
        userAgent: this.getUserAgent(req),
      });

      this.setSessionCookie(req, res, result.sessionToken);
      res.clearCookie('admin_token', { path: '/' });
      res.redirect(302, '/spadmin');
    } catch (err) {
      if (err instanceof ForbiddenException) {
        this.handleSetupClosed(req, res);
        return;
      }
      const message =
        err instanceof Error ? err.message : 'راه‌اندازی اولیه ناموفق بود.';
      res.redirect(302, `/spadmin/setup?error=${encodeURIComponent(message)}`);
    }
  }

  @Get('login')
  async loginPage(
    @Req() req: Request,
    @Res() res: Response,
    @Query('error') error?: string,
    @Query('flash') flash?: string,
    @Query('next') next?: string,
  ): Promise<void> {
    if (!(await this.adminAuth.hasSuperAdmin())) {
      res.redirect(302, '/spadmin/setup');
      return;
    }

    const existingToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (existingToken) {
      const principal =
        await this.adminAuth.authenticateSessionToken(existingToken);
      if (principal) {
        res.redirect(302, getDefaultLandingPath(principal));
        return;
      }
    }

    attachAdminLocals(res, null);
    res.render('admin/login', {
      layout: 'main',
      title: 'ورود به پنل مدیریت',
      active: 'login',
      standaloneLayout: true,
      error,
      flash,
      next: sanitizeNextPath(next),
    });
  }

  @Post('login')
  async loginSubmit(
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!(await this.adminAuth.hasSuperAdmin())) {
      res.redirect(302, '/spadmin/setup');
      return;
    }

    const safeNext = sanitizeNextPath(body.next);
    try {
      const result = await this.adminAuth.login({
        username: body.username || '',
        password: body.password || '',
        ip: this.getClientIp(req),
        userAgent: this.getUserAgent(req),
      });

      this.setSessionCookie(req, res, result.sessionToken);
      res.clearCookie('admin_token', { path: '/' });
      res.redirect(302, safeNext || getDefaultLandingPath(result.principal));
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ورود به پنل مدیریت ناموفق بود.';
      const params = new URLSearchParams({ error: message });
      if (safeNext) {
        params.set('next', safeNext);
      }
      res.redirect(302, `/spadmin/login?${params.toString()}`);
    }
  }

  @Get('logout')
  async logoutGet(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.performLogout(req, res);
  }

  @Post('logout')
  async logoutPost(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.performLogout(req, res);
  }

  @Get('no-access')
  @UseGuards(AdminTokenGuard)
  @AllowAnyAdmin()
  noAccessPage(@Res() res: Response): void {
    res.render('admin/forbidden', {
      layout: 'main',
      title: 'عدم دسترسی',
      active: 'forbidden',
      message:
        'برای حساب کاربری شما هنوز هیچ دسترسی صفحه‌ای تعریف نشده است. لطفاً با مدیر ارشد تماس بگیرید.',
      noAccessiblePages: true,
      defaultLandingPath: '/spadmin/no-access',
    });
  }

  private async performLogout(req: Request, res: Response): Promise<void> {
    const token = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (token) {
      await this.adminAuth.logoutByToken(token);
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/spadmin' });
    res.clearCookie('admin_token', { path: '/' });
    res.redirect(
      302,
      `/spadmin/login?flash=${encodeURIComponent('با موفقیت خارج شدید.')}`,
    );
  }

  private handleSetupClosed(req: Request, res: Response): void {
    const accept =
      typeof req.headers.accept === 'string' ? req.headers.accept : '';
    if (accept.includes('text/html')) {
      res.redirect(302, '/spadmin/login');
      return;
    }
    res.status(403).json({
      statusCode: 403,
      message: 'راه‌اندازی اولیه قبلاً انجام شده است.',
      error: 'Forbidden',
    });
  }

  private setSessionCookie(req: Request, res: Response, token: string): void {
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/spadmin',
      secure: this.isHttps(req),
      maxAge: SESSION_TTL_MS,
    });
  }

  private isHttps(req: Request): boolean {
    if (req.secure) return true;
    const forwardedProto = req.headers['x-forwarded-proto'];
    if (typeof forwardedProto === 'string') {
      return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
    }
    return false;
  }

  private getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  private getUserAgent(req: Request): string | null {
    const ua = req.headers['user-agent'];
    return typeof ua === 'string' && ua.trim() ? ua.trim() : null;
  }
}
