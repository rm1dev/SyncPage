import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Render,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  BadRequestException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { Request, Response } from 'express';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { AdminTokenGuard } from '../../common/guards/admin-token.guard';
import {
  AdminPermission,
  getDefaultLandingPath,
} from '../admin-auth/admin-permissions';
import {
  AllowAnyAdmin,
  RequirePermissions,
} from '../admin-auth/require-permissions.decorator';
import {
  FailedWebhookFilter,
  FormEngineService,
  WebhookInvocationFilter,
} from '../form-engine/form-engine.service';
import {
  adminWebhookHeaders,
  safeForm,
  safeProfile,
  webhookMethod,
} from '../form-engine/webhook-config';
import {
  extractTemplateVariables,
  PAYMENT_WEBHOOK_VARIABLES,
  SKU_REQUIRED_WEBHOOK_VARIABLES,
  SYSTEM_WEBHOOK_VARIABLES,
} from '../form-engine/webhook-template';
import { DeploymentService } from '../deployment/deployment.service';
import { NodesService } from '../nodes/nodes.service';
import { VersionService } from '../updates/version.service';
import { isOutdated } from '../../common/app-version';
import {
  createExcelWorkbook,
  formatJalaliDateTime,
} from '../../common/excel.util';
// jdate.js extends standard classes
import 'jdate.js';

import { WebhookService } from '../form-engine/webhook.service';
import { KavenegarService } from '../form-engine/kavenegar.service';
import { IntegrationProfileService } from '../form-engine/integration-profile.service';
import { OutboxService } from '../sync/outbox.service';
import { CategoryService } from '../categories/category.service';
import { ProductService } from '../payments/product.service';
import { PaymentFilter, PaymentService } from '../payments/payment.service';
import {
  extractPayerInfo,
  formatPaymentJalaliDate,
  parseJalaliDateBoundary,
} from '../payments/payment-payer.util';
import { PaypingService } from '../payments/payping.service';
import { GeoService } from '../geo/geo.service';
import { PaymentStatus } from '@prisma/client';

@Controller('spadmin')
export class AdminController {
  constructor(
    private readonly forms: FormEngineService,
    private readonly deployment: DeploymentService,
    private readonly nodes: NodesService,
    private readonly versions: VersionService,
    private readonly webhook: WebhookService,
    private readonly kavenegar: KavenegarService,
    private readonly profiles: IntegrationProfileService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
    private readonly categories: CategoryService,
    private readonly products: ProductService,
    private readonly payments: PaymentService,
    private readonly payping: PaypingService,
    private readonly geo: GeoService,
  ) {}

  private enrichProfileForUi<
    T extends {
      webhookUrl?: string | null;
      webhookMethod?: string;
      webhookHeaders?: unknown;
      webhookBodyTemplate?: string | null;
      googleSheetUrl?: string | null;
    },
  >(profile: T) {
    const safe = safeProfile(profile);
    const headerValues =
      profile.webhookHeaders &&
      typeof profile.webhookHeaders === 'object' &&
      !Array.isArray(profile.webhookHeaders)
        ? Object.values(profile.webhookHeaders as Record<string, string>)
        : [];
    const combinedText = [
      profile.webhookUrl || '',
      ...headerValues,
      profile.webhookMethod !== 'GET' ? profile.webhookBodyTemplate || '' : '',
    ].join(' ');

    const requiredFormFields: string[] = [];
    const seenFields = new Set<string>();
    let usesPaymentVars = false;
    let requiresSku = false;
    let usesQuantity = false;

    for (const rawVar of extractTemplateVariables(combinedText)) {
      const lower = rawVar.toLowerCase();
      if (SYSTEM_WEBHOOK_VARIABLES.has(lower)) continue;
      if (lower.startsWith('utm_') || lower.startsWith('sp_utm_')) continue;
      if (PAYMENT_WEBHOOK_VARIABLES.has(lower)) {
        if (lower === 'quantity') {
          usesQuantity = true;
        } else {
          usesPaymentVars = true;
        }
        if (SKU_REQUIRED_WEBHOOK_VARIABLES.has(lower)) {
          requiresSku = true;
        }
        continue;
      }
      if (!seenFields.has(lower)) {
        seenFields.add(lower);
        requiredFormFields.push(rawVar);
      }
    }

    return {
      ...safe,
      hasWebhook: Boolean(profile.webhookUrl?.trim()),
      hasSheet: Boolean(profile.googleSheetUrl?.trim()),
      hasBodyTemplate: Boolean(profile.webhookBodyTemplate?.trim()),
      requiredFormFields,
      usesPaymentVars,
      requiresSku,
      usesQuantity,
    };
  }

  private groupByCategory<
    T extends { category?: { id: string; name: string } | null },
  >(items: T[]) {
    const groups = new Map<
      string,
      { id?: string; name: string; isDefault: boolean; items: T[] }
    >();
    for (const item of items) {
      const name = item.category?.name || 'بدون دسته بندی';
      const id = item.category?.id;
      const isDefault = !item.category;
      const group = groups.get(name) || {
        id,
        name,
        isDefault,
        items: [],
      };
      group.items.push(item);
      groups.set(name, group);
    }
    return [...groups.values()].sort((a, b) => {
      if (a.isDefault) return 1;
      if (b.isDefault) return -1;
      return a.name.localeCompare(b.name, 'fa');
    });
  }

  private paginationView(
    path: string,
    filters: Record<string, string | undefined>,
    pagination: {
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
    },
  ) {
    const buildUrl = (targetPage: number) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value) params.set(key, value);
      }
      params.set('page', String(targetPage));
      params.set('pageSize', String(pagination.pageSize));
      return `${path}?${params.toString()}`;
    };

    return {
      ...pagination,
      hasPrevious: pagination.page > 1,
      hasNext: pagination.page < pagination.totalPages,
      previousUrl: buildUrl(Math.max(1, pagination.page - 1)),
      nextUrl: buildUrl(Math.min(pagination.totalPages, pagination.page + 1)),
    };
  }

  @Get()
  @UseGuards(AdminTokenGuard)
  @AllowAnyAdmin()
  async dashboard(
    @Req() req: Request,
    @Res() res: Response,
    @Query('flash') flash?: string,
  ) {
    if (req.adminUser?.role !== 'SUPER_ADMIN') {
      return res.redirect(getDefaultLandingPath(req.adminUser));
    }

    const [forms, nodes, formMetrics, masterUpdate, nodesVersion] =
      await Promise.all([
        this.forms.list(),
        this.nodes.list(),
        this.forms.getDashboardMetrics(),
        this.versions.getMasterStatus(),
        this.versions.getNodesVersionStatus(),
      ]);
    const outdatedNodes = nodesVersion.nodes.filter((n) => n.outdated);
    return res.render('admin/dashboard', {
      layout: 'main',
      title: 'داشبورد',
      active: 'dashboard',
      flash,
      appVersion: masterUpdate.localVersion,
      masterUpdate,
      outdatedNodes,
      nodeUpdateCommand: nodesVersion.nodeUpdateCommand,
      forms: forms.map((f) => ({
        ...f,
        fieldCount: Array.isArray(f.body) ? f.body.length : 0,
      })),
      formMetrics,
      nodeCount: nodes.length,
      onlineCount: nodes.filter((n) => n.status === 'ONLINE').length,
    });
  }

  @Get('profiles')
  @UseGuards(AdminTokenGuard)
  @Render('admin/profiles')
  async profilesPage(
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const profiles = (await this.profiles.list()).map((p) => {
      const enriched = this.enrichProfileForUi(p);
      const abandonedFormCount = p._count.abandonedCartForms ?? 0;
      const totalConnectedForms = p._count.forms + abandonedFormCount;
      return {
        ...enriched,
        abandonedFormCount,
        totalConnectedForms,
      };
    });
    return {
      layout: 'main',
      title: 'قالب‌های اتصال (وب‌هوک)',
      active: 'profiles',
      flash,
      error,
      profiles,
    };
  }

  @Get('profiles/new')
  @UseGuards(AdminTokenGuard)
  @Render('admin/profile-edit')
  newProfile() {
    return {
      layout: 'main',
      title: 'افزودن قالب اتصال',
      active: 'profiles',
      profile: { webhookMethod: 'POST', webhookHeaderNames: [] },
      startRow: 2,
    };
  }

  @Post('profiles')
  @UseGuards(AdminTokenGuard)
  async createProfile(
    @Body() body: Record<string, string>,
    @Res() res: Response,
  ) {
    try {
      const columnMapping = body.columnMapping
        ? JSON.parse(body.columnMapping)
        : null;
      await this.profiles.create({
        name: body.name,
        webhookUrl: body.webhookUrl || null,
        webhookMethod: webhookMethod(body.webhookMethod || 'POST'),
        webhookHeaders: adminWebhookHeaders(body.webhookHeaderRows),
        webhookBodyTemplate: body.webhookBodyTemplate || null,
        googleSheetUrl: body.googleSheetUrl || null,
        googleSheetMeta: columnMapping
          ? { startRow: Number(body.startRow) || 2, columns: columnMapping }
          : null,
      });
      return res.redirect(
        '/spadmin/profiles?flash=' + encodeURIComponent('قالب اتصال ساخته شد'),
      );
    } catch (err) {
      return res.status(400).render('admin/profile-edit', {
        layout: 'main',
        title: 'افزودن قالب اتصال',
        active: 'profiles',
        error: err instanceof Error ? err.message : 'Create failed',
        profile: {
          name: body.name,
          webhookUrl: body.webhookUrl,
          webhookMethod: body.webhookMethod || 'POST',
          webhookBodyTemplate: body.webhookBodyTemplate,
          googleSheetUrl: body.googleSheetUrl,
          webhookHeaderNames: [],
        },
        columnMappingJson: body.columnMapping,
        startRow: body.startRow,
      });
    }
  }

  @Get('profiles/:id')
  @UseGuards(AdminTokenGuard)
  @Render('admin/profile-edit')
  async editProfile(@Param('id') id: string) {
    const profile = safeProfile(await this.profiles.getById(id));
    const meta: any = profile.googleSheetMeta || {};
    return {
      layout: 'main',
      title: 'ویرایش قالب اتصال',
      active: 'profiles',
      profile,
      columnMappingJson: meta.columns
        ? JSON.stringify(meta.columns, null, 2)
        : '',
      startRow: meta.startRow || 2,
    };
  }

  @Post('profiles/:id')
  @UseGuards(AdminTokenGuard)
  async updateProfile(
    @Param('id') id: string,
    @Body() body: Record<string, string>,
    @Res() res: Response,
  ) {
    let storedHeaderNames: string[] = [];
    try {
      const stored = await this.profiles.getById(id);
      storedHeaderNames = safeProfile(stored).webhookHeaderNames;
      const columnMapping = body.columnMapping
        ? JSON.parse(body.columnMapping)
        : null;
      await this.profiles.update(id, {
        name: body.name,
        webhookUrl: body.webhookUrl || null,
        webhookMethod: webhookMethod(body.webhookMethod || 'POST'),
        webhookHeaders: adminWebhookHeaders(
          body.webhookHeaderRows,
          stored.webhookHeaders,
        ),
        webhookBodyTemplate: body.webhookBodyTemplate || null,
        googleSheetUrl: body.googleSheetUrl || null,
        googleSheetMeta: columnMapping
          ? { startRow: Number(body.startRow) || 2, columns: columnMapping }
          : null,
      });
      return res.redirect(
        '/spadmin/profiles?flash=' +
          encodeURIComponent(
            'قالب اتصال به‌روز شد و تمامی فرم‌های متصل ویرایش شدند.',
          ),
      );
    } catch (err) {
      return res.status(400).render('admin/profile-edit', {
        layout: 'main',
        title: 'ویرایش قالب اتصال',
        active: 'profiles',
        error: err instanceof Error ? err.message : 'Update failed',
        profile: {
          id,
          name: body.name,
          webhookUrl: body.webhookUrl,
          webhookMethod: body.webhookMethod || 'POST',
          webhookBodyTemplate: body.webhookBodyTemplate,
          googleSheetUrl: body.googleSheetUrl,
          webhookHeaderNames: storedHeaderNames,
        },
        columnMappingJson: body.columnMapping,
        startRow: body.startRow,
      });
    }
  }

  @Post('profiles/:id/delete')
  @UseGuards(AdminTokenGuard)
  async deleteProfile(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.profiles.remove(id);
      return res.redirect(
        '/spadmin/profiles?flash=' + encodeURIComponent('پروفایل حذف شد'),
      );
    } catch (err) {
      return res.redirect(
        '/spadmin/profiles?error=' +
          encodeURIComponent(
            err instanceof Error ? err.message : 'Delete failed',
          ),
      );
    }
  }

  @Get('forms')
  @UseGuards(AdminTokenGuard)
  @Render('admin/forms')
  async formsPage(
    @Query('q') q?: string,
    @Query('edit') editId?: string,
    @Query('new') newForm?: string,
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const [rawForms, rawProfiles, categories, allProducts] = await Promise.all([
      this.forms.listWithSubmissionCounts(q),
      this.profiles.list(),
      this.categories.list(),
      this.products.list(),
    ]);
    const profiles = rawProfiles.map((p) => this.enrichProfileForUi(p));

    const safeForms = rawForms.map(safeForm);
    let form: any = {
      webhookMethod: 'POST',
      otpEnabled: false,
      otpField: 'mobile',
      otpTemplate: 'verify',
      sendUtmToWebhook: true,
      sendUtmToSheet: true,
      paymentEnabled: false,
      abandonedCartEnabled: false,
      abandonedWebhookMethod: 'POST',
      abandonedWebhookHeaderNames: [],
    };
    let bodyJson = JSON.stringify(
      [
        { type: 'text', name: 'fullName', label: 'نام کامل', required: true },
        { type: 'text', name: 'mobile', label: 'شماره موبایل', required: true },
      ],
      null,
      2,
    );
    let columnMappingJson = JSON.stringify(
      { fullName: 'A', mobile: 'B' },
      null,
      2,
    );
    let startRow = 2;

    if (editId) {
      try {
        form = safeForm(await this.forms.getById(editId));
        const meta: any = form.googleSheetMeta || {};
        bodyJson = JSON.stringify(form.body, null, 2);
        columnMappingJson = meta.columns
          ? JSON.stringify(meta.columns, null, 2)
          : '';
        startRow = meta.startRow || 2;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'فرم پیدا نشد';
        return {
          layout: 'main',
          title: 'مدیریت فرم‌ها',
          active: 'forms',
          forms: safeForms.map((item) => ({
            ...item,
            fieldCount: Array.isArray(item.body) ? item.body.length : 0,
            submissionCount: item._count.submissions,
            hasSubmissions: item._count.submissions > 0,
          })),
          formGroups: this.groupByCategory(
            safeForms.map((item) => ({
              ...item,
              fieldCount: Array.isArray(item.body) ? item.body.length : 0,
              submissionCount: item._count.submissions,
              hasSubmissions: item._count.submissions > 0,
            })),
          ),
          profiles,
          categories,
          form,
          bodyJson,
          columnMappingJson,
          startRow,
          error: message,
          editing: false,
          showEditor: false,
          flash,
          q,
        };
      }
    }

    let attachedProductIds = new Set<string>();
    if (form && form.formProducts) {
      attachedProductIds = new Set(
        form.formProducts.map((fp: any) => fp.productId),
      );
    }
    const products = allProducts.map((p) => ({
      ...p,
      sku: p.sku || '',
      formattedPrice: p.price.toLocaleString('fa-IR'),
      formattedSpecialPrice:
        p.specialPrice != null ? p.specialPrice.toLocaleString('fa-IR') : null,
      isAttached: attachedProductIds.has(p.id),
    }));

    return {
      layout: 'main',
      title: 'مدیریت فرم‌ها',
      active: 'forms',
      forms: safeForms.map((item) => ({
        ...item,
        fieldCount: Array.isArray(item.body) ? item.body.length : 0,
        submissionCount: item._count.submissions,
        hasSubmissions: item._count.submissions > 0,
      })),
      formGroups: this.groupByCategory(
        safeForms.map((item) => ({
          ...item,
          fieldCount: Array.isArray(item.body) ? item.body.length : 0,
          submissionCount: item._count.submissions,
          hasSubmissions: item._count.submissions > 0,
        })),
      ),
      profiles,
      categories,
      products,
      form,
      bodyJson,
      columnMappingJson,
      startRow,
      q,
      flash,
      error,
      editing: Boolean(editId),
      showEditor: Boolean(editId || newForm),
    };
  }

  @Get('forms/new')
  @UseGuards(AdminTokenGuard)
  newFormRedirect(@Res() res: Response) {
    return res.redirect('/spadmin/forms?new=1');
  }

  @Get('forms/:id')
  @UseGuards(AdminTokenGuard)
  editFormRedirect(@Param('id') id: string, @Res() res: Response) {
    return res.redirect(`/spadmin/forms?edit=${encodeURIComponent(id)}`);
  }

  @Post('forms/categories')
  @UseGuards(AdminTokenGuard)
  async createFormCategory(@Body('name') name: string, @Res() res: Response) {
    try {
      await this.categories.create(name);
      return res.redirect(
        '/spadmin/forms?flash=' + encodeURIComponent('دسته بندی ایجاد شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Category creation failed';
      return res.redirect(
        `/spadmin/forms?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('forms/categories/:id')
  @UseGuards(AdminTokenGuard)
  async updateFormCategory(
    @Param('id') id: string,
    @Body('name') name: string,
    @Res() res: Response,
  ) {
    try {
      await this.categories.update(id, name);
      return res.redirect(
        '/spadmin/forms?flash=' + encodeURIComponent('دسته بندی ویرایش شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ویرایش دسته بندی با خطا مواجه شد';
      return res.redirect(
        `/spadmin/forms?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('forms/categories/:id/delete')
  @UseGuards(AdminTokenGuard)
  async deleteFormCategory(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.categories.delete(id);
      return res.redirect(
        '/spadmin/forms?flash=' +
          encodeURIComponent(
            'دسته بندی حذف شد و آیتم‌های مربوطه به بدون دسته بندی منتقل شدند',
          ),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'حذف دسته بندی با خطا مواجه شد';
      return res.redirect(
        `/spadmin/forms?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('forms')
  @UseGuards(AdminTokenGuard)
  async createForm(@Body() body: Record<string, string>, @Res() res: Response) {
    try {
      const fields = JSON.parse(body.body || '[]');
      const columnMapping = body.columnMapping
        ? JSON.parse(body.columnMapping)
        : null;
      const rawPids = (body as any).productIds;
      const productIds = (
        Array.isArray(rawPids) ? rawPids : rawPids ? [rawPids] : []
      ).filter((v: string) => Boolean(v) && v !== '__NONE__');

      await this.forms.create({
        title: body.title,
        categoryId: body.categoryId || null,
        key: body.key,
        slug: body.slug,
        body: fields,
        webhookMethod: webhookMethod(body.webhookMethod),
        webhookHeaders: adminWebhookHeaders(body.webhookHeaderRows),
        webhookUrl: body.webhookUrl || null,
        webhookBodyTemplate: body.webhookBodyTemplate || null,
        googleSheetUrl: body.googleSheetUrl || null,
        googleSheetMeta: columnMapping
          ? { startRow: Number(body.startRow) || 2, columns: columnMapping }
          : undefined,
        otpEnabled: body.otpEnabled === 'true' || body.otpEnabled === 'on',
        otpField: body.otpField || 'mobile',
        otpTemplate: body.otpTemplate || 'verify',
        otpLength: body.otpLength ? parseInt(body.otpLength, 10) : 5,
        sendUtmToWebhook:
          body.sendUtmToWebhook === 'true' || body.sendUtmToWebhook === 'on',
        sendUtmToSheet:
          body.sendUtmToSheet === 'true' || body.sendUtmToSheet === 'on',
        profileId: body.profileId || null,
        paymentEnabled:
          body.paymentEnabled === 'true' || body.paymentEnabled === 'on',
        abandonedCartEnabled:
          body.abandonedCartEnabled === 'true' ||
          body.abandonedCartEnabled === 'on',
        abandonedProfileId: body.abandonedProfileId || null,
        abandonedWebhookMethod:
          body.abandonedWebhookMethod === undefined
            ? undefined
            : webhookMethod(body.abandonedWebhookMethod),
        abandonedWebhookHeaders: adminWebhookHeaders(
          body.abandonedWebhookHeaderRows,
        ),
        abandonedWebhookUrl: body.abandonedWebhookUrl || null,
        abandonedWebhookBodyTemplate:
          body.abandonedWebhookBodyTemplate === undefined
            ? undefined
            : body.abandonedWebhookBodyTemplate || null,
        productIds,
      });
      return res.redirect(
        '/spadmin/forms?flash=' + encodeURIComponent('فرم ذخیره شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'ذخیره فرم ناموفق بود؛ تنظیمات و هدرهای وب‌هوک را بررسی کنید.';
      return res
        .status(400)
        .redirect(`/spadmin/forms?new=1&error=${encodeURIComponent(message)}`);
    }
  }

  @Post('forms/:id')
  @UseGuards(AdminTokenGuard)
  async updateForm(
    @Param('id') id: string,
    @Body() body: Record<string, string>,
    @Res() res: Response,
  ) {
    try {
      const fields = JSON.parse(body.body || '[]');
      const columnMapping = body.columnMapping
        ? JSON.parse(body.columnMapping)
        : null;
      const stored = await this.forms.getById(id);
      const rawPids = (body as any).productIds;
      const productIds = (
        Array.isArray(rawPids) ? rawPids : rawPids ? [rawPids] : []
      ).filter((v: string) => Boolean(v) && v !== '__NONE__');

      await this.forms.update(id, {
        webhookMethod:
          body.webhookMethod === undefined
            ? undefined
            : webhookMethod(body.webhookMethod),
        webhookHeaders: adminWebhookHeaders(
          body.webhookHeaderRows,
          stored.webhookHeaders,
        ),
        webhookBodyTemplate:
          body.webhookBodyTemplate === undefined
            ? undefined
            : body.webhookBodyTemplate || null,
        title: body.title,
        categoryId: body.categoryId || null,
        slug: body.slug,
        body: fields,
        webhookUrl: body.webhookUrl || null,
        googleSheetUrl: body.googleSheetUrl || null,
        googleSheetMeta: columnMapping
          ? { startRow: Number(body.startRow) || 2, columns: columnMapping }
          : undefined,
        otpEnabled: body.otpEnabled === 'true' || body.otpEnabled === 'on',
        otpField: body.otpField || 'mobile',
        otpTemplate: body.otpTemplate || 'verify',
        otpLength: body.otpLength ? parseInt(body.otpLength, 10) : 5,
        sendUtmToWebhook:
          body.sendUtmToWebhook === 'true' || body.sendUtmToWebhook === 'on',
        sendUtmToSheet:
          body.sendUtmToSheet === 'true' || body.sendUtmToSheet === 'on',
        profileId: body.profileId || null,
        paymentEnabled:
          body.paymentEnabled === 'true' || body.paymentEnabled === 'on',
        abandonedCartEnabled:
          body.abandonedCartEnabled === 'true' ||
          body.abandonedCartEnabled === 'on',
        abandonedProfileId: body.abandonedProfileId || null,
        abandonedWebhookMethod:
          body.abandonedWebhookMethod === undefined
            ? undefined
            : webhookMethod(body.abandonedWebhookMethod),
        abandonedWebhookHeaders: adminWebhookHeaders(
          body.abandonedWebhookHeaderRows,
          stored.abandonedWebhookHeaders,
        ),
        abandonedWebhookUrl: body.abandonedWebhookUrl || null,
        abandonedWebhookBodyTemplate:
          body.abandonedWebhookBodyTemplate === undefined
            ? undefined
            : body.abandonedWebhookBodyTemplate || null,
        productIds,
      });
      return res.redirect(
        '/spadmin/forms?flash=' + encodeURIComponent('فرم به‌روز شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'ویرایش فرم ناموفق بود؛ تنظیمات و هدرهای وب‌هوک را بررسی کنید.';
      return res
        .status(400)
        .redirect(
          `/spadmin/forms?edit=${encodeURIComponent(id)}&error=${encodeURIComponent(message)}`,
        );
    }
  }

  @Get('products')
  @UseGuards(AdminTokenGuard)
  @Render('admin/products')
  async productsPage(
    @Query('q') q?: string,
    @Query('edit') editId?: string,
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const rawProducts = await this.products.listWithFilter(q);
    let editProduct: any = null;
    if (editId) {
      try {
        editProduct = await this.products.getById(editId);
      } catch {}
    }

    const products = rawProducts.map((p) => {
      const d = new Date(p.createdAt);
      const j = (d as any).jalali;
      const jalaliDate = j
        ? `${j.year}/${String(j.month).padStart(2, '0')}/${String(j.date).padStart(2, '0')}`
        : d.toLocaleDateString('fa-IR');

      return {
        ...p,
        formattedPrice: p.price.toLocaleString('fa-IR'),
        formattedSpecialPrice:
          p.specialPrice != null
            ? p.specialPrice.toLocaleString('fa-IR')
            : null,
        jalaliDate,
      };
    });

    return {
      layout: 'main',
      title: 'مدیریت محصولات',
      active: 'products',
      products,
      editProduct,
      showForm: !!editProduct,
      q,
      flash,
      error,
    };
  }

  /**
   * قیمت ویژه اختیاری است: مقدار خالی یعنی «قیمت ویژه ندارد» و null ذخیره می‌شود.
   * قیمت ویژه نباید از قیمت اصلی بیشتر باشد.
   */
  private parseSpecialPrice(
    value: string | undefined,
    price: number,
  ): number | null {
    if (value == null || !value.toString().trim()) return null;
    const num = parseInt(value.toString().trim(), 10);
    if (isNaN(num) || num < 100) {
      throw new BadRequestException('قیمت ویژه معتبر نیست (حداقل ۱۰۰ تومان)');
    }
    if (num > price) {
      throw new BadRequestException('قیمت ویژه نباید از قیمت اصلی بیشتر باشد');
    }
    return num;
  }

  @Post('products')
  @UseGuards(AdminTokenGuard)
  async createProduct(
    @Body('title') title: string,
    @Body('sku') sku: string,
    @Body('price') price: string,
    @Body('specialPrice') specialPrice: string,
    @Body('description') description: string,
    @Res() res: Response,
  ) {
    try {
      if (!title?.trim()) {
        throw new BadRequestException('عنوان محصول الزامی است');
      }
      const numPrice = parseInt(price, 10);
      if (isNaN(numPrice) || numPrice < 100) {
        throw new BadRequestException(
          'مبلغ محصول معتبر نیست (حداقل ۱۰۰ تومان)',
        );
      }
      const numSpecialPrice = this.parseSpecialPrice(specialPrice, numPrice);
      await this.products.create({
        title,
        sku,
        price: numPrice,
        specialPrice: numSpecialPrice,
        description,
      });
      return res.redirect(
        '/spadmin/products?flash=' +
          encodeURIComponent('محصول جدید با موفقیت ثبت شد'),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت محصول';
      return res.redirect('/spadmin/products?error=' + encodeURIComponent(msg));
    }
  }

  @Post('products/:id')
  @UseGuards(AdminTokenGuard)
  async updateProduct(
    @Param('id') id: string,
    @Body('title') title: string,
    @Body('sku') sku: string,
    @Body('price') price: string,
    @Body('specialPrice') specialPrice: string,
    @Body('description') description: string,
    @Res() res: Response,
  ) {
    try {
      if (!title?.trim()) {
        throw new BadRequestException('عنوان محصول الزامی است');
      }
      const numPrice = parseInt(price, 10);
      if (isNaN(numPrice) || numPrice < 100) {
        throw new BadRequestException(
          'مبلغ محصول معتبر نیست (حداقل ۱۰۰ تومان)',
        );
      }
      const numSpecialPrice = this.parseSpecialPrice(specialPrice, numPrice);
      await this.products.update(id, {
        title,
        sku,
        price: numPrice,
        specialPrice: numSpecialPrice,
        description,
      });
      return res.redirect(
        '/spadmin/products?flash=' +
          encodeURIComponent('تغییرات محصول با موفقیت ذخیره شد'),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ویرایش محصول';
      return res.redirect(
        `/spadmin/products?edit=${encodeURIComponent(id)}&error=${encodeURIComponent(msg)}`,
      );
    }
  }

  @Post('products/:id/delete')
  @UseGuards(AdminTokenGuard)
  async deleteProduct(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.products.remove(id);
      return res.redirect(
        '/spadmin/products?flash=' + encodeURIComponent('محصول حذف شد'),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در حذف محصول';
      return res.redirect('/spadmin/products?error=' + encodeURIComponent(msg));
    }
  }

  @Get('landings')
  @UseGuards(AdminTokenGuard)
  @Render('admin/landings')
  async landingsPage(
    @Query('q') q?: string,
    @Query('previewId') previewId?: string,
    @Query('slug') slug?: string,
    @Query('categoryId') categoryId?: string,
    @Query('checksum') checksum?: string,
    @Query('previewUrl') previewUrl?: string,
    @Query('flash') flash?: string,
    @Query('error') error?: string,
    @Query('operation') operation?: string,
  ) {
    const [rawLandings, pendingSyncCount, categories] = await Promise.all([
      this.deployment.listLandings(q),
      this.outbox.getMasterPendingSyncCount(),
      this.categories.list(),
    ]);

    const landings = rawLandings.map((l) => {
      const d = new Date(l.updatedAt);
      const j = (d as any).jalali;
      const jdateStr = j
        ? `${j.year}/${String(j.month).padStart(2, '0')}/${String(j.date).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
        : d.toLocaleString('fa-IR');

      let landingUrl = `/${l.slug}/`;
      const domain = this.config.get<string>('domain');
      if (domain) {
        landingUrl = `//${domain}/${l.slug}/`;
      }

      return {
        ...l,
        checksumShort: l.checksum ? l.checksum.slice(0, 12) + '…' : '—',
        updatedAtFa: jdateStr,
        isActive: l.status === 'ACTIVE',
        landingUrl,
      };
    });

    return {
      layout: 'main',
      title: 'مدیریت لندینگ‌ها',
      active: 'landings',
      landings,
      landingGroups: this.groupByCategory(landings),
      pendingSyncCount,
      previewId,
      slug,
      categoryId,
      categories,
      q,
      checksum,
      previewUrl,
      flash,
      error,
      operation,
    };
  }

  @Get('api/sync-operations/:id')
  @UseGuards(AdminTokenGuard)
  getSyncOperation(@Param('id') id: string) {
    return this.deployment.getSyncOperationStatus(id);
  }

  @Post('landings/categories')
  @UseGuards(AdminTokenGuard)
  async createLandingCategory(
    @Body('name') name: string,
    @Res() res: Response,
  ) {
    try {
      await this.categories.create(name);
      return res.redirect(
        '/spadmin/landings?flash=' + encodeURIComponent('دسته بندی ایجاد شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Category creation failed';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/categories/:id')
  @UseGuards(AdminTokenGuard)
  async updateLandingCategory(
    @Param('id') id: string,
    @Body('name') name: string,
    @Res() res: Response,
  ) {
    try {
      await this.categories.update(id, name);
      return res.redirect(
        '/spadmin/landings?flash=' + encodeURIComponent('دسته بندی ویرایش شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ویرایش دسته بندی با خطا مواجه شد';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/categories/:id/delete')
  @UseGuards(AdminTokenGuard)
  async deleteLandingCategory(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.categories.delete(id);
      return res.redirect(
        '/spadmin/landings?flash=' +
          encodeURIComponent(
            'دسته بندی حذف شد و لندینگ‌های مربوطه به بدون دسته بندی منتقل شدند',
          ),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'حذف دسته بندی با خطا مواجه شد';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/upload')
  @UseGuards(AdminTokenGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dir = join(process.env.TEMP_PATH || './temp', 'uploads');
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, file, cb) => {
          cb(null, `${Date.now()}-${file.originalname}`);
        },
      }),
      limits: { fileSize: 100 * 1024 * 1024 },
    }),
  )
  async uploadLanding(
    @UploadedFile() file: Express.Multer.File,
    @Body('slug') slug: string,
    @Body('categoryId') categoryId: string,
    @Res() res: Response,
  ) {
    try {
      if (!file) throw new BadRequestException('فایل ZIP الزامی است');
      const result = await this.deployment.uploadPreview(slug, file.path);
      const q = new URLSearchParams({
        previewId: result.previewId,
        slug: result.slug,
        categoryId: categoryId || '',
        checksum: result.checksum,
        previewUrl: result.previewUrl,
      });
      return res.redirect(`/spadmin/landings?${q.toString()}`);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'بارگذاری ناموفق بود';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/confirm')
  @UseGuards(AdminTokenGuard)
  async confirmLanding(
    @Body() body: { previewId: string; slug: string; categoryId?: string },
    @Res() res: Response,
  ) {
    try {
      const landing = await this.deployment.confirm(
        body.previewId,
        body.slug,
        body.categoryId,
      );
      const operation = await this.deployment.trackSyncOperation([body.slug]);
      return res.redirect(
        `/spadmin/landings?operation=${encodeURIComponent(operation.id)}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'استقرار با خطا مواجه شد';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/sync-all')
  @UseGuards(AdminTokenGuard)
  async syncAllLandingsPage(@Res() res: Response) {
    try {
      const result = await this.deployment.syncAll();
      return res.redirect(
        `/spadmin/landings?operation=${encodeURIComponent(result.operationId)}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'همگام‌سازی ناموفق بود';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/sync/:slug')
  @UseGuards(AdminTokenGuard)
  async syncSingleLandingPage(
    @Param('slug') slug: string,
    @Res() res: Response,
  ) {
    try {
      const operation = await this.deployment.syncSingle(slug);
      return res.redirect(
        `/spadmin/landings?operation=${encodeURIComponent(operation.id)}`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'همگام‌سازی ناموفق بود';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/:slug/category')
  @UseGuards(AdminTokenGuard)
  async reassignLandingCategory(
    @Param('slug') slug: string,
    @Body('categoryId') categoryId: string,
    @Res() res: Response,
  ) {
    try {
      await this.deployment.reassignCategory(slug, categoryId || null);
      return res.redirect(
        '/spadmin/landings?flash=' +
          encodeURIComponent('دسته بندی لندینگ به روز شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Category update failed';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/:slug')
  @UseGuards(AdminTokenGuard)
  async updateLanding(
    @Param('slug') slug: string,
    @Body('categoryId') categoryId: string,
    @Res() res: Response,
  ) {
    try {
      await this.deployment.updateLandingCategory(slug, categoryId || null);
      return res.redirect(
        '/spadmin/landings?flash=' +
          encodeURIComponent('دسته بندی لندینگ به روز شد'),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'ویرایش لندینگ ناموفق بود';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('landings/delete/:slug')
  @UseGuards(AdminTokenGuard)
  async deleteLanding(@Param('slug') slug: string, @Res() res: Response) {
    try {
      await this.deployment.deleteLanding(slug);
      return res.redirect(
        `/spadmin/landings?flash=${encodeURIComponent(`لندینگ ${slug} حذف شد و دستور حذف به نودها ارسال گردید`)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'حذف ناموفق بود';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Get('deploy')
  @UseGuards(AdminTokenGuard)
  deployPageRedirect(@Res() res: Response) {
    return res.redirect('/spadmin/landings');
  }

  @Post('deploy/upload')
  @UseGuards(AdminTokenGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dir = join(process.env.TEMP_PATH || './temp', 'uploads');
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, file, cb) => {
          cb(null, `${Date.now()}-${file.originalname}`);
        },
      }),
      limits: { fileSize: 100 * 1024 * 1024 },
    }),
  )
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Body('slug') slug: string,
    @Body('categoryId') categoryId: string,
    @Res() res: Response,
  ) {
    try {
      if (!file) throw new BadRequestException('ZIP required');
      const result = await this.deployment.uploadPreview(slug, file.path);
      const q = new URLSearchParams({
        previewId: result.previewId,
        slug: result.slug,
        categoryId: categoryId || '',
        checksum: result.checksum,
        previewUrl: result.previewUrl,
      });
      return res.redirect(`/spadmin/landings?${q.toString()}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Upload failed';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('deploy/confirm')
  @UseGuards(AdminTokenGuard)
  async confirm(
    @Body() body: { previewId: string; slug: string; categoryId?: string },
    @Res() res: Response,
  ) {
    try {
      await this.deployment.confirm(body.previewId, body.slug, body.categoryId);
      return res.redirect(
        `/spadmin/landings?flash=${encodeURIComponent('لندینگ مستقر و در صف همگام‌سازی قرار گرفت')}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Confirm failed';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('deploy/sync-all')
  @UseGuards(AdminTokenGuard)
  async syncAllLandings(@Res() res: Response) {
    try {
      const result = await this.deployment.syncAll();
      return res.redirect(
        `/spadmin/landings?flash=${encodeURIComponent(`همگام‌سازی ${result.synced} لندینگ آغاز شد`)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sync failed';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('deploy/sync/:slug')
  @UseGuards(AdminTokenGuard)
  async syncSingleLanding(@Param('slug') slug: string, @Res() res: Response) {
    try {
      await this.deployment.syncSingle(slug);
      return res.redirect(
        `/spadmin/landings?flash=${encodeURIComponent(`همگام‌سازی مجدد ${slug} آغاز شد`)}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sync failed';
      return res.redirect(
        `/spadmin/landings?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Get('settings')
  @UseGuards(AdminTokenGuard)
  @Render('admin/settings')
  async settingsPage(
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const [kavenegarApiKey, paypingApiToken, geoConfig, geoLastSyncedAt] =
      await Promise.all([
        this.kavenegar.getApiKey(),
        this.payping.getApiToken(),
        this.geo.getConfig(),
        this.geo.getLastSyncedAt(),
      ]);

    const geoLastSyncFa = geoLastSyncedAt
      ? formatJalaliDateTime(geoLastSyncedAt)
      : null;

    return {
      layout: 'main',
      title: 'تنظیمات سیستم',
      active: 'settings',
      kavenegarApiKey,
      paypingApiToken,
      geoUrl: geoConfig.url,
      geoToken: geoConfig.token,
      geoLastSyncFa,
      flash,
      error,
    };
  }

  @Post('settings/geo')
  @UseGuards(AdminTokenGuard)
  async saveGeoSettings(
    @Body('url') url: string,
    @Body('token') token: string,
    @Res() res: Response,
  ) {
    await this.geo.setConfig({
      url: url || '',
      token: token || '',
    });
    return res.redirect(
      '/spadmin/settings?flash=' +
        encodeURIComponent('تنظیمات استان/شهر ذخیره شد'),
    );
  }

  @Post('settings/geo/sync')
  @UseGuards(AdminTokenGuard)
  async syncGeoNow(@Res() res: Response) {
    const result = await this.geo.syncNow('manual');
    if (!result.ok) {
      return res.redirect(
        '/spadmin/settings?error=' +
          encodeURIComponent(result.error || 'خطا در سینک استان/شهر'),
      );
    }
    return res.redirect(
      '/spadmin/settings?flash=' +
        encodeURIComponent(
          `سینک استان/شهر انجام شد (${result.provinces} استان، ${result.cities} شهر)`,
        ),
    );
  }

  @Post('settings/kavenegar')
  @UseGuards(AdminTokenGuard)
  async saveKavenegarSetting(
    @Body('apiKey') apiKey: string,
    @Res() res: Response,
  ) {
    await this.kavenegar.setApiKey(apiKey);
    return res.redirect(
      '/spadmin/settings?flash=' +
        encodeURIComponent('تنظیمات کاوه‌نگار ذخیره شد'),
    );
  }

  @Post('settings/payping')
  @UseGuards(AdminTokenGuard)
  async savePaypingSetting(
    @Body('apiToken') apiToken: string,
    @Res() res: Response,
  ) {
    await this.payping.setApiToken(apiToken || '');
    return res.redirect(
      '/spadmin/settings?flash=' +
        encodeURIComponent('تنظیمات درگاه پی‌پینگ با موفقیت ذخیره شد'),
    );
  }

  @Post('settings/payping/test')
  @UseGuards(AdminTokenGuard)
  async testPaypingSetting(
    @Body('apiToken') apiToken: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    try {
      let rawDomain = this.config.get<string>('domain') || 'land.sikaap.com';
      if (
        rawDomain.includes('localhost') ||
        rawDomain.startsWith('127.0.0.1')
      ) {
        rawDomain = 'land.sikaap.com';
      }
      const domain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
      const returnUrl = `https://${domain}/test/verify`;

      const result = await this.payping.createPayment(
        {
          amount: 1000,
          returnUrl,
          description: 'تست درگاه پرداخت پی‌پینگ (۱۰۰۰ تومان)',
        },
        apiToken,
      );

      return res.json({
        ok: true,
        paymentUrl: result.paymentUrl,
        code: result.code,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'خطا در ایجاد لینک پرداخت تستی';
      return res.status(400).json({
        ok: false,
        message: msg,
      });
    }
  }

  private parsePaymentQuery(query: Record<string, string | undefined>) {
    const clean = (value?: string) =>
      typeof value === 'string' && value.trim() ? value.trim() : undefined;

    const name = clean(query.name);
    const mobile = clean(query.mobile);
    const paymentQuery = clean(query.paymentQuery);
    const formId = clean(query.formId);
    const productId = clean(query.productId);
    const rawStatus = clean(query.status);
    const status =
      rawStatus &&
      (Object.values(PaymentStatus) as string[]).includes(rawStatus)
        ? (rawStatus as PaymentStatus)
        : undefined;
    const startDate = clean(query.startDate);
    const endDate = clean(query.endDate);
    const invoiceNumber = clean(query.invoiceNumber);
    const refId = clean(query.refId);
    const cardNumber = clean(query.cardNumber);
    const minAmount = clean(query.minAmount);
    const maxAmount = clean(query.maxAmount);
    const edgeNodeId = clean(query.edgeNodeId);

    const startBoundary = parseJalaliDateBoundary(startDate, 'start');
    const endBoundary = parseJalaliDateBoundary(endDate, 'end');
    const invalidDateFilter = Boolean(
      startBoundary.invalid || endBoundary.invalid,
    );

    const filter: PaymentFilter = {
      formId,
      productId,
      edgeNodeId,
      status,
      fromDate: startBoundary.date,
      toDate: endBoundary.date,
      invalidDateFilter,
      payerName: name,
      payerMobile: mobile,
      paymentQuery,
      invoiceNumber,
      refId,
      cardNumber,
      minAmount,
      maxAmount,
    };

    const queryParams: Record<string, string | undefined> = {
      name,
      mobile,
      paymentQuery,
      formId,
      productId,
      status,
      startDate,
      endDate,
      invoiceNumber,
      refId,
      cardNumber,
      minAmount,
      maxAmount,
      edgeNodeId,
    };

    const hasAdvancedPaymentFilters = Boolean(
      invoiceNumber ||
      refId ||
      cardNumber ||
      minAmount ||
      maxAmount ||
      edgeNodeId,
    );
    const hasActiveFilters = Boolean(
      name ||
      mobile ||
      paymentQuery ||
      formId ||
      productId ||
      status ||
      startDate ||
      endDate ||
      hasAdvancedPaymentFilters,
    );

    return {
      filter,
      queryParams,
      hasActiveFilters,
      hasAdvancedPaymentFilters,
    };
  }

  private buildPaymentFilterChips(
    queryParams: Record<string, string | undefined>,
    forms: Array<{ id: string; title: string }>,
    products: Array<{ id: string; title: string }>,
    nodes: Array<{ id: string; title: string }>,
  ): Array<{ label: string; value: string; removeUrl: string }> {
    const formTitleById = new Map(forms.map((f) => [f.id, f.title]));
    const productTitleById = new Map(products.map((p) => [p.id, p.title]));
    const nodeTitleById = new Map(nodes.map((n) => [n.id, n.title]));
    const statusLabelMap: Record<string, string> = {
      COMPLETED: 'موفق',
      PENDING: 'در انتظار',
      FAILED: 'ناموفق',
      REVERSED: 'ریورس شده',
    };

    const labels: Array<[string, string, (val: string) => string]> = [
      ['name', 'نام', (v) => v],
      ['mobile', 'موبایل', (v) => v],
      ['paymentQuery', 'جستجو', (v) => v],
      ['status', 'وضعیت', (v) => statusLabelMap[v] || v],
      ['formId', 'فرم', (v) => formTitleById.get(v) || v],
      ['productId', 'محصول', (v) => productTitleById.get(v) || v],
      ['startDate', 'از تاریخ', (v) => v],
      ['endDate', 'تا تاریخ', (v) => v],
      ['invoiceNumber', 'فاکتور', (v) => `#${v.replace(/^#/, '')}`],
      ['refId', 'RefID', (v) => v],
      ['cardNumber', 'شماره کارت', (v) => v],
      ['minAmount', 'حداقل مبلغ', (v) => `${v} تومان`],
      ['maxAmount', 'حداکثر مبلغ', (v) => `${v} تومان`],
      [
        'edgeNodeId',
        'نود مبدا',
        (v) => (v === 'master' ? 'سرور Master' : nodeTitleById.get(v) || v),
      ],
    ];

    const chips: Array<{ label: string; value: string; removeUrl: string }> =
      [];
    for (const [key, label, formatValue] of labels) {
      const val = queryParams[key];
      if (!val) continue;
      const params = new URLSearchParams();
      for (const [otherKey, otherVal] of Object.entries(queryParams)) {
        if (otherKey !== key && otherVal) {
          params.set(otherKey, otherVal);
        }
      }
      const hasRemaining = [...params.keys()].length > 0;
      if (hasRemaining) {
        params.set('page', '1');
      }
      chips.push({
        label,
        value: formatValue(val),
        removeUrl: hasRemaining
          ? `/spadmin/payments?${params.toString()}`
          : '/spadmin/payments',
      });
    }
    return chips;
  }

  @Get('payments')
  @UseGuards(AdminTokenGuard)
  @RequirePermissions(AdminPermission.PAYMENTS_VIEW)
  @Render('admin/payments')
  async paymentsPage(
    @Req() req: Request,
    @Query() query: Record<string, string | undefined>,
  ) {
    const canViewLeadInfo = req.adminUser?.role === 'SUPER_ADMIN';
    const [forms, products, nodes] = await Promise.all([
      this.forms.list(),
      this.products.list(),
      this.nodes.list(),
    ]);

    const { filter, queryParams, hasActiveFilters, hasAdvancedPaymentFilters } =
      this.parsePaymentQuery(query);

    const page = Math.max(1, Number.parseInt(query.page || '1', 10) || 1);
    const pageSize = Math.min(
      100,
      Math.max(10, Number.parseInt(query.pageSize || '20', 10) || 20),
    );
    const result = await this.payments.listPaginated(filter, page, pageSize);

    const statusLabelMap: Record<PaymentStatus, string> = {
      COMPLETED: 'موفق',
      PENDING: 'در انتظار',
      REVERSED: 'ریورس شده',
      FAILED: 'ناموفق',
    };
    const statusClassMap: Record<PaymentStatus, string> = {
      COMPLETED: 'is-completed',
      PENDING: 'is-pending',
      REVERSED: 'is-reversed',
      FAILED: 'is-failed',
    };

    const payments = result.items.map((p) => {
      const payer = extractPayerInfo(p.form, p.submission?.payload);
      const createdAtFa = formatPaymentJalaliDate(p.createdAt);
      const verifiedAtFa = formatPaymentJalaliDate(p.verifiedAt);
      const settledAtFa = formatPaymentJalaliDate(p.settledAt);
      const [createdDatePart = createdAtFa, createdTimePart = ''] =
        createdAtFa.split(' ');
      const verifiedShort = verifiedAtFa
        ? createdDatePart && verifiedAtFa.startsWith(`${createdDatePart} `)
          ? verifiedAtFa.slice(createdDatePart.length + 1)
          : verifiedAtFa
        : '';
      const payCode = p.payCode || null;
      const payCodeShort =
        payCode && payCode.length > 12 ? `${payCode.slice(0, 8)}…` : payCode;

      return {
        id: p.id,
        invoiceNumber: p.invoiceNumber,
        payerName: payer.name,
        payerMobile: payer.mobile,
        formTitle: p.form?.title || '—',
        formSlug: p.form?.slug || '',
        productTitle: p.product?.title || '—',
        productSku: p.product?.sku || null,
        quantity: p.quantity,
        formattedQuantity: p.quantity.toLocaleString('fa-IR'),
        showQuantity: p.quantity > 1,
        amount: p.amount,
        formattedAmount: p.amount.toLocaleString('fa-IR'),
        formattedUnitPrice:
          p.unitPrice != null ? p.unitPrice.toLocaleString('fa-IR') : null,
        formattedUnitSpecialPrice:
          p.unitSpecialPrice != null
            ? p.unitSpecialPrice.toLocaleString('fa-IR')
            : null,
        hasPricingBreakdown: Boolean(
          p.unitPrice != null || p.unitSpecialPrice != null,
        ),
        status: p.status,
        statusLabel: statusLabelMap[p.status] || p.status,
        statusClass: statusClassMap[p.status] || 'is-failed',
        isCompleted: p.status === 'COMPLETED',
        isPending: p.status === 'PENDING',
        isReversed: p.status === 'REVERSED',
        isFailed: p.status === 'FAILED',
        refId: p.refId,
        payCode,
        payCodeShort,
        cardNumber: p.cardNumber,
        nodeTitle: p.edgeNode ? p.edgeNode.title : 'سرور Master',
        createdAtFa,
        createdDatePart,
        createdTimePart,
        verifiedAtFa,
        verifiedShort,
        settledAtFa,
        showSettledAt: Boolean(settledAtFa && settledAtFa !== verifiedAtFa),
        submissionPayload:
          canViewLeadInfo && p.submission?.payload
            ? JSON.stringify(p.submission.payload, null, 2)
            : null,
        errorMessage: p.errorMessage,
      };
    });

    const minimalForms = forms.map((f) => ({
      id: f.id,
      title: f.title,
      key: f.key,
    }));
    const minimalProducts = products.map((p) => ({ id: p.id, title: p.title }));
    const minimalNodes = nodes.map((n) => ({ id: n.id, title: n.title }));
    const advancedFiltersCount = [
      queryParams.invoiceNumber,
      queryParams.refId,
      queryParams.cardNumber,
      queryParams.minAmount,
      queryParams.maxAmount,
      queryParams.edgeNodeId,
    ].filter(Boolean).length;

    return {
      layout: 'main',
      title: 'پرداخت‌ها',
      active: 'payments',
      forms: minimalForms,
      products: minimalProducts,
      nodes: minimalNodes,
      ...queryParams,
      isStatusAll: !queryParams.status,
      hasActiveFilters,
      hasAdvancedPaymentFilters,
      advancedFiltersCount,
      activeFilterChips: this.buildPaymentFilterChips(
        queryParams,
        minimalForms,
        minimalProducts,
        minimalNodes,
      ),
      payments,
      displayedCountFa: payments.length.toLocaleString('fa-IR'),
      pagination: this.paginationView(
        '/spadmin/payments',
        queryParams,
        result.pagination,
      ),
      stats: {
        totalCount: result.pagination.total,
        completedCount: result.stats.completedCount,
        pendingCount: result.stats.pendingCount,
        failedCount: result.stats.failedCount,
        formattedTotalCount: result.pagination.total.toLocaleString('fa-IR'),
        formattedCompletedCount:
          result.stats.completedCount.toLocaleString('fa-IR'),
        formattedPendingCount:
          result.stats.pendingCount.toLocaleString('fa-IR'),
        formattedFailedCount: result.stats.failedCount.toLocaleString('fa-IR'),
        formattedTotalAmount:
          result.stats.totalCompletedAmount.toLocaleString('fa-IR'),
      },
    };
  }

  @Get('payments/export/excel')
  @UseGuards(AdminTokenGuard)
  @RequirePermissions(AdminPermission.PAYMENTS_EXPORT)
  async exportPaymentsExcel(
    @Query() query: Record<string, string | undefined>,
    @Res() res?: Response,
  ) {
    const { filter } = this.parsePaymentQuery(query);
    const rawPayments = await this.payments.list(filter);

    const buffer = await this.payments.exportExcel(rawPayments);

    if (res) {
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="payments-${Date.now()}.xlsx"`,
      );
      return res.send(buffer);
    }
    return buffer;
  }

  @Get('submissions')
  @UseGuards(AdminTokenGuard)
  @Render('admin/submissions')
  async submissionsPage(
    @Query('formId') formId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('otpFilter') otpFilter?: string,
    @Query('utmFilter') utmFilter?: string,
    @Query('page') pageValue?: string,
    @Query('pageSize') pageSizeValue?: string,
  ) {
    const forms = await this.forms.list();
    const activeFormId = formId || undefined;

    let fromDate: Date | undefined;
    let toDate: Date | undefined;

    // در صورتی که تاریخ جلالی باشد، تبدیل به میلادی
    if (startDate) {
      const [jy, jm, jd] = startDate.split('/').map(Number);
      if (jy && jm && jd) {
        const g = (Date as any).jalaliToGregorian(jy, jm, jd);
        fromDate = new Date(g.year, g.month - 1, g.date, 0, 0, 0, 0);
      }
    }

    if (endDate) {
      const [jy, jm, jd] = endDate.split('/').map(Number);
      if (jy && jm && jd) {
        const g = (Date as any).jalaliToGregorian(jy, jm, jd);
        toDate = new Date(g.year, g.month - 1, g.date, 23, 59, 59, 999);
      }
    }

    const page = Math.max(1, Number.parseInt(pageValue || '1', 10) || 1);
    const pageSize = Math.min(
      100,
      Math.max(10, Number.parseInt(pageSizeValue || '20', 10) || 20),
    );
    const result = await this.forms.listSubmissionsPaginated(
      activeFormId,
      fromDate,
      toDate,
      otpFilter,
      utmFilter,
      page,
      pageSize,
    );

    const submissions = result.items.map((s) => {
      const d = new Date(s.createdAt);
      const j = (d as any).jalali;
      const jdateStr = j
        ? `${j.year}/${String(j.month).padStart(2, '0')}/${String(j.date).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
        : d.toLocaleString('fa-IR');

      const payloadObj = s.payload as Record<string, unknown>;
      const utms: { key: string; value: string }[] = [];

      // استخراج UTM ها برای نمایش
      if (payloadObj) {
        for (const [key, val] of Object.entries(payloadObj)) {
          if (key.startsWith('utm_')) {
            utms.push({ key: key.replace('utm_', ''), value: String(val) });
          }
        }
      }

      return {
        id: s.id,
        formTitle: s.form?.title || '—',
        jalaliDate: jdateStr,
        nodeTitle: s.edgeNode ? s.edgeNode.title : 'سرور Master (لوکال)',
        payloadStr: JSON.stringify(s.payload, null, 2),
        otpStatus: s.otpStatus,
        isVerified: s.otpStatus === 'VERIFIED',
        isUnverified: s.otpStatus === 'UNVERIFIED',
        utms,
        utmStr: utms.length > 0 ? true : false,
      };
    });

    return {
      layout: 'main',
      title: 'لیدها',
      active: 'submissions',
      forms,
      activeFormId,
      startDate,
      endDate,
      otpFilter,
      utmFilter,
      submissions,
      pagination: this.paginationView(
        '/spadmin/submissions',
        {
          formId,
          startDate,
          endDate,
          otpFilter,
          utmFilter,
        },
        result.pagination,
      ),
    };
  }

  @Get('submissions/export/excel')
  @UseGuards(AdminTokenGuard)
  async exportSubmissionsExcel(
    @Query('formId') formId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('otpFilter') otpFilter?: string,
    @Query('utmFilter') utmFilter?: string,
    @Res() res?: Response,
  ) {
    let fromDate: Date | undefined;
    let toDate: Date | undefined;

    if (startDate) {
      const [jy, jm, jd] = startDate.split('/').map(Number);
      if (jy && jm && jd) {
        const g = (Date as any).jalaliToGregorian(jy, jm, jd);
        fromDate = new Date(g.year, g.month - 1, g.date, 0, 0, 0, 0);
      }
    }

    if (endDate) {
      const [jy, jm, jd] = endDate.split('/').map(Number);
      if (jy && jm && jd) {
        const g = (Date as any).jalaliToGregorian(jy, jm, jd);
        toDate = new Date(g.year, g.month - 1, g.date, 23, 59, 59, 999);
      }
    }

    const rawSubmissions = await this.forms.listSubmissions(
      formId || undefined,
      fromDate,
      toDate,
      otpFilter,
      utmFilter,
    );

    // استخراج تمام کلیدهای منحصر به فرد payload برای ستون‌های داینامیک
    const payloadKeys = new Set<string>();
    const utmKeys = new Set<string>();

    rawSubmissions.forEach((s) => {
      const payloadObj = (s.payload || {}) as Record<string, unknown>;
      Object.keys(payloadObj).forEach((k) => {
        if (k.startsWith('utm_')) {
          utmKeys.add(k);
        } else {
          payloadKeys.add(k);
        }
      });
    });

    const columns = [
      { header: 'شناسه لید', key: 'id', width: 36 },
      { header: 'عنوان فرم', key: 'formTitle', width: 22 },
      { header: 'کلید فرم', key: 'formKey', width: 18 },
      { header: 'نود مبدا', key: 'nodeTitle', width: 20 },
      { header: 'وضعیت OTP', key: 'otpStatus', width: 16 },
      { header: 'تاریخ ثبت (جلالی)', key: 'jalaliDate', width: 22 },
      { header: 'تاریخ میلادی', key: 'createdAt', width: 22 },
      ...Array.from(payloadKeys).map((key) => ({
        header: key,
        key: `payload_${key}`,
        width: 20,
      })),
      ...Array.from(utmKeys).map((key) => ({
        header: `UTM: ${key.replace('utm_', '')}`,
        key: `utm_${key}`,
        width: 18,
      })),
    ];

    const rows = rawSubmissions.map((s) => {
      const payloadObj = (s.payload || {}) as Record<string, unknown>;
      let otpLabel = 'بدون OTP';
      if (s.otpStatus === 'VERIFIED') otpLabel = 'تایید شده';
      else if (s.otpStatus === 'UNVERIFIED') otpLabel = 'تایید نشده';

      const rowData: Record<string, any> = {
        id: s.id,
        formTitle: s.form?.title || '—',
        formKey: (s.form as any)?.key || '—',
        nodeTitle: s.edgeNode ? s.edgeNode.title : 'سرور Master (لوکال)',
        otpStatus: otpLabel,
        jalaliDate: formatJalaliDateTime(s.createdAt),
        createdAt: new Date(s.createdAt)
          .toISOString()
          .replace('T', ' ')
          .substring(0, 19),
      };

      payloadKeys.forEach((key) => {
        const val = payloadObj[key];
        rowData[`payload_${key}`] =
          val !== undefined && val !== null
            ? typeof val === 'object'
              ? JSON.stringify(val)
              : String(val)
            : '';
      });

      utmKeys.forEach((key) => {
        const val = payloadObj[key];
        rowData[`utm_${key}`] =
          val !== undefined && val !== null ? String(val) : '';
      });

      return rowData;
    });

    const buffer = await createExcelWorkbook('Submissions', columns, rows);
    const fileName = `leads_export_${Date.now()}.xlsx`;

    res?.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res?.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res?.send(buffer);
  }

  private parseWebhookFilter(
    statusValue?: string,
    formId?: string,
    q?: string,
    kindValue?: string,
  ): WebhookInvocationFilter {
    return {
      status:
        statusValue === 'success' || statusValue === 'failed'
          ? statusValue
          : undefined,
      kind:
        kindValue === 'STANDARD' || kindValue === 'ABANDONED_CART'
          ? kindValue
          : undefined,
      formId: formId?.trim() || undefined,
      q: q?.trim() || undefined,
    };
  }

  private parseFailedWebhookFilter(
    typeValue?: string,
    formId?: string,
    q?: string,
  ): FailedWebhookFilter {
    return {
      type:
        typeValue === 'payment' ||
        typeValue === 'abandoned' ||
        typeValue === 'lead'
          ? typeValue
          : undefined,
      formId: formId?.trim() || undefined,
      q: q?.trim() || undefined,
    };
  }

  @Get('developers/webhook-history')
  @UseGuards(AdminTokenGuard)
  @Render('admin/webhook-history')
  async webhookHistoryPage() {
    const forms = await this.forms.list();
    return {
      layout: 'main',
      title: 'فراخوانی‌های وب‌هوک',
      active: 'webhook-history',
      forms,
    };
  }

  @Get('api/webhook-invocations')
  @UseGuards(AdminTokenGuard)
  async webhookInvocations(
    @Query('page') pageValue?: string,
    @Query('pageSize') pageSizeValue?: string,
    @Query('status') statusValue?: string,
    @Query('kind') kindValue?: string,
    @Query('formId') formId?: string,
    @Query('q') q?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageValue || '1', 10) || 1);
    const pageSize = Math.min(
      100,
      Math.max(10, Number.parseInt(pageSizeValue || '20', 10) || 20),
    );
    const filter = this.parseWebhookFilter(statusValue, formId, q, kindValue);
    const result = await this.forms.listWebhookInvocations(
      page,
      pageSize,
      filter,
    );

    return {
      ...result,
      items: result.items.map((item) => ({
        id: item.id,
        kind: item.kind,
        attempt: item.attempt,
        requestUrl: item.requestUrl,
        requestBody: item.requestBody,
        success: item.success,
        responseStatus: item.responseStatus,
        responseBody: item.responseBody,
        responseHeaders: item.responseHeaders,
        error: item.error,
        durationMs: item.durationMs,
        createdAt: item.createdAt.toISOString(),
        formId: item.submission.form.id,
        formTitle: item.submission.form.title,
        formKey: item.submission.form.key,
        formSlug: item.submission.form.slug,
        requestMethod:
          item.kind === 'ABANDONED_CART'
            ? item.submission.form.abandonedWebhookMethod || 'POST'
            : item.submission.form.webhookMethod || 'POST',
        submissionId: item.submissionId,
        nodeTitle: item.submission.edgeNode?.title || 'سرور Master (لوکال)',
        payment: item.submission.payment
          ? {
              invoiceNumber: item.submission.payment.invoiceNumber,
              amount: item.submission.payment.amount,
              refId: item.submission.payment.refId,
              status: item.submission.payment.status,
            }
          : null,
      })),
    };
  }

  @Get('developers/webhook-history/export/excel')
  @UseGuards(AdminTokenGuard)
  async exportWebhookInvocationsExcel(
    @Res() res: Response,
    @Query('status') statusValue?: string,
    @Query('kind') kindValue?: string,
    @Query('formId') formId?: string,
    @Query('q') q?: string,
  ) {
    const filter = this.parseWebhookFilter(statusValue, formId, q, kindValue);
    const result = await this.forms.listWebhookInvocations(
      undefined,
      undefined,
      filter,
    );

    const columns = [
      { header: 'شناسه فراخوانی', key: 'id', width: 36 },
      { header: 'نوع وب‌هوک', key: 'kind', width: 18 },
      { header: 'عنوان فرم', key: 'formTitle', width: 22 },
      { header: 'کلید فرم', key: 'formKey', width: 18 },
      { header: 'شناسه لید (Submission)', key: 'submissionId', width: 36 },
      { header: 'نود مبدا', key: 'nodeTitle', width: 20 },
      { header: 'تلاش', key: 'attempt', width: 10 },
      { header: 'آدرس وب‌هوک (URL)', key: 'requestUrl', width: 35 },
      { header: 'بدنه درخواست (Request Body)', key: 'requestBody', width: 35 },
      { header: 'نتیجه', key: 'status', width: 12 },
      { header: 'کد وضعیت HTTP', key: 'responseStatus', width: 16 },
      { header: 'زمان پاسخ (ms)', key: 'durationMs', width: 16 },
      { header: 'متن خطا', key: 'error', width: 30 },
      { header: 'پاسخ سرور (Response Body)', key: 'responseBody', width: 35 },
      { header: 'هدرهای پاسخ (Headers)', key: 'responseHeaders', width: 25 },
      { header: 'تاریخ فراخوانی (جلالی)', key: 'jalaliDate', width: 22 },
      { header: 'تاریخ میلادی', key: 'createdAt', width: 22 },
    ];

    const rows = result.items.map((item) => ({
      id: item.id,
      kind: item.kind === 'ABANDONED_CART' ? 'سبد خرید رهاشده' : 'اصلی',
      formTitle: item.submission.form.title,
      formKey: item.submission.form.key,
      submissionId: item.submissionId,
      nodeTitle: item.submission.edgeNode?.title || 'سرور Master (لوکال)',
      attempt: item.attempt,
      requestUrl: item.requestUrl,
      requestBody: item.requestBody || '—',
      status: item.success ? 'موفق' : 'ناموفق',
      responseStatus: item.responseStatus ? String(item.responseStatus) : '—',
      durationMs:
        item.durationMs !== null && item.durationMs !== undefined
          ? item.durationMs
          : '—',
      error: item.error || '—',
      responseBody: item.responseBody || '—',
      responseHeaders: item.responseHeaders
        ? JSON.stringify(item.responseHeaders)
        : '—',
      jalaliDate: formatJalaliDateTime(item.createdAt),
      createdAt: new Date(item.createdAt)
        .toISOString()
        .replace('T', ' ')
        .substring(0, 19),
    }));

    const buffer = await createExcelWorkbook(
      'WebhookInvocations',
      columns,
      rows,
    );
    const fileName = `webhook_invocations_${Date.now()}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(buffer);
  }

  @Get('failed-webhooks')
  @UseGuards(AdminTokenGuard)
  @Render('admin/failed-webhooks')
  async failedWebhooksPage(
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const forms = await this.forms.list();
    return {
      layout: 'main',
      title: 'خطاهای وب‌هوک',
      active: 'failed-webhooks',
      flash,
      error,
      forms,
    };
  }

  @Get('api/failed-webhooks')
  @UseGuards(AdminTokenGuard)
  async failedWebhooksApi(
    @Query('page') pageValue?: string,
    @Query('pageSize') pageSizeValue?: string,
    @Query('type') typeValue?: string,
    @Query('formId') formId?: string,
    @Query('q') q?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageValue || '1', 10) || 1);
    const pageSize = Math.min(
      100,
      Math.max(10, Number.parseInt(pageSizeValue || '20', 10) || 20),
    );
    const filter = this.parseFailedWebhookFilter(typeValue, formId, q);
    const result = await this.forms.listFailedWebhooks(page, pageSize, filter);

    return {
      pagination: result.pagination,
      stats: result.stats,
      items: result.items.map((s) => {
        const isAbandoned =
          filter.type === 'abandoned' ||
          (filter.type !== 'payment' &&
            filter.type !== 'lead' &&
            s.webhookStatus !== 'FAILED' &&
            s.abandonedWebhookStatus === 'FAILED');
        const webhookKind: 'STANDARD' | 'ABANDONED_CART' = isAbandoned
          ? 'ABANDONED_CART'
          : 'STANDARD';
        const latest =
          s.webhookInvocations.find((inv) => inv.kind === webhookKind) ??
          s.webhookInvocations[0] ??
          null;
        return {
          id: s.id,
          webhookKind,
          formId: s.form.id,
          formTitle: s.form.title,
          formKey: s.form.key,
          formSlug: s.form.slug,
          requestMethod: isAbandoned
            ? s.form.abandonedWebhookMethod || 'POST'
            : s.form.webhookMethod || 'POST',
          nodeTitle: s.edgeNode?.title || 'سرور Master (لوکال)',
          attempts: isAbandoned
            ? s.abandonedWebhookAttempts
            : s.webhookAttempts,
          lastError:
            (isAbandoned ? s.abandonedWebhookLastError : s.webhookLastError) ||
            latest?.error ||
            null,
          payload: s.payload,
          createdAt: s.createdAt.toISOString(),
          updatedAt: s.updatedAt.toISOString(),
          payment: s.payment
            ? {
                invoiceNumber: s.payment.invoiceNumber,
                amount: s.payment.amount,
                quantity: s.payment.quantity,
                refId: s.payment.refId,
                status: s.payment.status,
                productTitle: s.payment.product?.title || null,
                productSku: s.payment.product?.sku || null,
              }
            : null,
          latestInvocation: latest
            ? {
                id: latest.id,
                kind: latest.kind,
                attempt: latest.attempt,
                requestUrl: latest.requestUrl,
                requestBody: latest.requestBody,
                responseStatus: latest.responseStatus,
                responseBody: latest.responseBody,
                responseHeaders: latest.responseHeaders,
                error: latest.error,
                durationMs: latest.durationMs,
                createdAt: latest.createdAt.toISOString(),
              }
            : null,
        };
      }),
    };
  }

  @Get('failed-webhooks/export/excel')
  @UseGuards(AdminTokenGuard)
  async exportFailedWebhooksExcel(
    @Res() res: Response,
    @Query('type') typeValue?: string,
    @Query('formId') formId?: string,
    @Query('q') q?: string,
  ) {
    const filter = this.parseFailedWebhookFilter(typeValue, formId, q);
    const result = await this.forms.listFailedWebhooks(
      undefined,
      undefined,
      filter,
    );
    const raw = result.items;

    // استخراج تمام کلیدهای منحصر به فرد payload برای ستون‌ها
    const payloadKeys = new Set<string>();
    raw.forEach((s) => {
      const payloadObj = (s.payload || {}) as Record<string, unknown>;
      Object.keys(payloadObj).forEach((k) => payloadKeys.add(k));
    });

    const columns = [
      { header: 'شناسه لید', key: 'id', width: 36 },
      { header: 'عنوان فرم', key: 'formTitle', width: 22 },
      { header: 'کلید فرم', key: 'formKey', width: 18 },
      { header: 'نود مبدا', key: 'nodeTitle', width: 20 },
      { header: 'شماره فاکتور', key: 'invoiceNumber', width: 14 },
      { header: 'تعداد تلاش', key: 'attempts', width: 14 },
      { header: 'کد وضعیت HTTP', key: 'responseStatus', width: 16 },
      { header: 'آخرین متن خطا', key: 'lastError', width: 35 },
      { header: 'آخرین بدنه درخواست', key: 'requestBody', width: 35 },
      { header: 'آخرین پاسخ سرور', key: 'responseBody', width: 35 },
      { header: 'تاریخ ثبت لید (جلالی)', key: 'jalaliDate', width: 22 },
      { header: 'آخرین بروزرسانی (جلالی)', key: 'updatedAtFa', width: 22 },
      { header: 'تاریخ میلادی', key: 'createdAt', width: 22 },
      ...Array.from(payloadKeys).map((key) => ({
        header: key,
        key: `payload_${key}`,
        width: 20,
      })),
    ];

    const rows = raw.map((s) => {
      const isAbandoned =
        filter.type === 'abandoned' ||
        (filter.type !== 'payment' &&
          filter.type !== 'lead' &&
          s.webhookStatus !== 'FAILED' &&
          s.abandonedWebhookStatus === 'FAILED');
      const webhookKind: 'STANDARD' | 'ABANDONED_CART' = isAbandoned
        ? 'ABANDONED_CART'
        : 'STANDARD';
      const latest =
        s.webhookInvocations.find((inv) => inv.kind === webhookKind) ??
        s.webhookInvocations[0] ??
        null;
      const payloadObj = (s.payload || {}) as Record<string, unknown>;
      const rowData: Record<string, unknown> = {
        id: s.id,
        formTitle: s.form?.title || '—',
        formKey: s.form?.key || '—',
        nodeTitle: s.edgeNode ? s.edgeNode.title : 'سرور Master (لوکال)',
        invoiceNumber: s.payment?.invoiceNumber ?? '—',
        attempts: isAbandoned ? s.abandonedWebhookAttempts : s.webhookAttempts,
        responseStatus: latest?.responseStatus ?? '—',
        lastError:
          (isAbandoned ? s.abandonedWebhookLastError : s.webhookLastError) ||
          latest?.error ||
          '—',
        requestBody: latest?.requestBody || '—',
        responseBody: latest?.responseBody || '—',
        jalaliDate: formatJalaliDateTime(s.createdAt),
        updatedAtFa: formatJalaliDateTime(s.updatedAt),
        createdAt: new Date(s.createdAt)
          .toISOString()
          .replace('T', ' ')
          .substring(0, 19),
      };

      payloadKeys.forEach((key) => {
        const val = payloadObj[key];
        if (
          typeof val === 'string' ||
          typeof val === 'number' ||
          typeof val === 'boolean'
        ) {
          rowData[`payload_${key}`] = String(val);
        } else if (val !== undefined && val !== null) {
          rowData[`payload_${key}`] = JSON.stringify(val);
        } else {
          rowData[`payload_${key}`] = '';
        }
      });

      return rowData;
    });

    const buffer = await createExcelWorkbook('FailedWebhooks', columns, rows);
    const fileName = `failed_webhooks_${Date.now()}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(buffer);
  }

  @Post('failed-webhooks/:id/retry')
  @UseGuards(AdminTokenGuard)
  async retryWebhook(
    @Param('id') id: string,
    @Query('kind') queryKind: string | undefined,
    @Body('kind') bodyKind: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const wantsJson =
      (typeof req.headers.accept === 'string' &&
        req.headers.accept.includes('application/json')) ||
      req.headers['x-requested-with'] === 'XMLHttpRequest';

    const rawKind = queryKind || bodyKind;
    const resolvedKind =
      rawKind === 'STANDARD' || rawKind === 'ABANDONED_CART'
        ? rawKind
        : undefined;

    try {
      await this.webhook.retryFailedWebhook(id, resolvedKind);
      if (wantsJson) {
        return res.json({
          success: true,
          message: 'وب‌هوک با موفقیت ارسال شد',
        });
      }
      return res.redirect(
        '/spadmin/failed-webhooks?flash=' +
          encodeURIComponent('وب‌هوک با موفقیت ارسال شد'),
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (wantsJson) {
        return res.status(400).json({
          success: false,
          error: message,
        });
      }
      return res.redirect(
        '/spadmin/failed-webhooks?error=' +
          encodeURIComponent(`ارسال مجدد ناموفق بود: ${message}`),
      );
    }
  }

  // --- مدیریت نودهای Edge ---

  @Get('nodes')
  @UseGuards(AdminTokenGuard)
  @Render('admin/nodes')
  async nodesPage(
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const [nodes, masterUpdate, nodesVersion] = await Promise.all([
      this.nodes.list(),
      this.versions.getMasterStatus(),
      this.versions.getNodesVersionStatus(),
    ]);

    // پروب کردن سلامتی برای بدست آوردن تعداد سابمیشن‌های منتظر (pending) در Edge
    const probes = await Promise.all(
      nodes.map((n) => this.nodes.probeHealth(n.id)),
    );

    const versionById = new Map(
      nodesVersion.nodes.map((n) => [n.id, n] as const),
    );

    return {
      layout: 'main',
      title: 'مدیریت نودها',
      active: 'nodes',
      flash,
      error,
      appVersion: masterUpdate.localVersion,
      masterUpdate,
      latestVersion: nodesVersion.latestVersion,
      nodeUpdateCommand: nodesVersion.nodeUpdateCommand,
      hasOutdatedNodes: nodesVersion.nodes.some((n) => n.outdated),
      nodes: nodes.map((n, idx) => {
        const v = versionById.get(n.id);
        const probe = probes[idx];
        return {
          ...n,
          lastSeenLabel: n.lastSeenAt
            ? new Date(n.lastSeenAt).toLocaleString('fa-IR')
            : '—',
          statusLabel: statusFa(n.status),
          statusClass: statusClass(n.status),
          rabbitStatusLabel: statusFa(n.rabbitStatus),
          rabbitStatusClass: statusClass(n.rabbitStatus),
          localVersion: v?.localVersion || null,
          versionOutdated: v?.outdated || false,
          versionUnreachable: v?.unreachable || false,
          pendingSubmissions: probe?.pendingSubmissions || 0,
          activeDownload: probe?.activeDownload || null,
        };
      }),
    };
  }

  @Get('nodes/new')
  @UseGuards(AdminTokenGuard)
  @Render('admin/node-edit')
  newNode() {
    return {
      layout: 'main',
      title: 'افزودن نود',
      active: 'nodes',
      node: { port: 3000 },
    };
  }

  @Post('nodes')
  @UseGuards(AdminTokenGuard)
  async createNode(@Body() body: Record<string, string>, @Res() res: Response) {
    try {
      const node = await this.nodes.create({
        title: body.title,
        host: body.host,
        port: body.port ? Number(body.port) : 3000,
        notes: body.notes,
      });
      return res.redirect(
        `/spadmin/nodes/${node.id}?flash=${encodeURIComponent('نود ساخته شد — کامند نصب را کپی کنید')}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Create failed';
      return res.status(400).render('admin/node-edit', {
        layout: 'main',
        title: 'افزودن نود',
        active: 'nodes',
        error: message,
        node: body,
      });
    }
  }

  @Get('nodes/:id')
  @UseGuards(AdminTokenGuard)
  @Render('admin/node-detail')
  async nodeDetail(
    @Param('id') id: string,
    @Query('flash') flash?: string,
    @Query('error') error?: string,
  ) {
    const node = await this.nodes.getById(id);
    const [masterUpdate, probed] = await Promise.all([
      this.versions.getMasterStatus(),
      this.nodes.probeHealth(id).catch(() => null),
    ]);
    const latest = masterUpdate.latestVersion;
    const localVersion = probed?.version || null;
    const versionOutdated =
      !!latest && !!localVersion && isOutdated(localVersion, latest);

    // مقایسه نسخه‌ها برای بررسی همگام بودن
    const edgeLandings = (probed as any)?.edgeLandings || [];
    const masterLandings = await this.deployment.listLandings();

    const landingStatus = masterLandings.map((ml) => {
      const el = edgeLandings.find((e: any) => e.slug === ml.slug);
      return {
        slug: ml.slug,
        masterVersion: ml.version,
        edgeVersion: el ? el.version : 'ندارد',
        isSynced:
          el && el.version === ml.version && el.checksum === ml.checksum,
      };
    });

    return {
      layout: 'main',
      title: node.title,
      active: 'nodes',
      flash,
      error,
      appVersion: masterUpdate.localVersion,
      landingStatus,
      node: {
        ...node,
        lastSeenLabel: node.lastSeenAt
          ? new Date(node.lastSeenAt).toLocaleString('fa-IR')
          : '—',
        statusLabel: statusFa(node.status),
        statusClass: statusClass(node.status),
        rabbitStatusLabel: statusFa(node.rabbitStatus),
        rabbitStatusClass: statusClass(node.rabbitStatus),
        localVersion,
        latestVersion: latest,
        versionOutdated,
        versionUnreachable: !probed?.ok,
        rabbitLiveOk: probed?.rabbitmq?.ok ?? null,
        rabbitLiveError: probed?.rabbitmq?.error || null,
        rabbitLiveQueue: probed?.rabbitmq?.queue || node.queueName,
        activeDownload: probed?.activeDownload,
        downloadHistory: probed?.downloadHistory,
      },
    };
  }

  @Get('api/nodes/:id/live-status')
  @UseGuards(AdminTokenGuard)
  async getLiveNodeStatus(@Param('id') id: string) {
    const node = await this.nodes.getById(id);
    const probed = await this.nodes.probeHealth(id).catch(() => null);
    const masterLandings = await this.deployment.listLandings();
    const edgeLandings = (probed as any)?.edgeLandings || [];

    const landingStatus = masterLandings.map((ml) => {
      const el = edgeLandings.find((e: any) => e.slug === ml.slug);
      return {
        slug: ml.slug,
        masterVersion: ml.version,
        edgeVersion: el ? el.version : null,
        isSynced:
          el && el.version === ml.version && el.checksum === ml.checksum,
      };
    });

    return {
      ok: !!probed?.ok,
      node: {
        id: node.id,
        title: node.title,
        status: node.status,
        rabbitStatus: node.rabbitStatus,
      },
      stats: {
        pendingSubmissions: (probed as any)?.pendingSubmissions || 0,
        activeDownload: (probed as any)?.activeDownload || null,
        downloadHistory: (probed as any)?.downloadHistory || [],
      },
      landingStatus,
    };
  }

  @Post('nodes/:id')
  @UseGuards(AdminTokenGuard)
  async updateNode(
    @Param('id') id: string,
    @Body() body: Record<string, string>,
    @Res() res: Response,
  ) {
    try {
      await this.nodes.update(id, {
        title: body.title,
        host: body.host,
        port: body.port ? Number(body.port) : undefined,
        notes: body.notes,
      });
      return res.redirect(
        `/spadmin/nodes/${id}?flash=${encodeURIComponent('نود به‌روز شد')}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Update failed';
      return res.redirect(
        `/spadmin/nodes/${id}?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('nodes/:id/verify')
  @UseGuards(AdminTokenGuard)
  async verifyNode(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.nodes.verify(id);
      return res.redirect(
        `/spadmin/nodes/${id}?flash=${encodeURIComponent('نود تایید شد (HTTP). اگر Rabbit قطع باشد لندینگ از HTTP pull می‌آید')}`,
      );
    } catch (err: unknown) {
      let text = 'تایید ناموفق';
      if (err instanceof HttpException) {
        const r = err.getResponse();
        if (typeof r === 'string') {
          text = r;
        } else if (r && typeof r === 'object' && 'message' in r) {
          const m = r.message;
          text = Array.isArray(m) ? m.join(', ') : String(m);
        } else {
          text = err.message;
        }
      } else if (err instanceof Error) {
        text = err.message;
      }
      return res.redirect(
        `/spadmin/nodes/${id}?error=${encodeURIComponent(text)}`,
      );
    }
  }

  @Post('nodes/:id/regenerate-token')
  @UseGuards(AdminTokenGuard)
  async regenerateToken(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.nodes.regenerateToken(id);
      return res.redirect(
        `/spadmin/nodes/${id}?flash=${encodeURIComponent('توکن نصب جدید ساخته شد')}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed';
      return res.redirect(
        `/spadmin/nodes/${id}?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('nodes/:id/sync-landings')
  @UseGuards(AdminTokenGuard)
  async syncLandingsToNode(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.nodes.syncAllLandingsToNode(id);
      return res.redirect(
        `/spadmin/nodes/${id}?flash=${encodeURIComponent('همه لندینگ‌های موجود برای این نود در صف ارسال قرار گرفتند')}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sync failed';
      return res.redirect(
        `/spadmin/nodes/${id}?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('nodes/:id/delete')
  @UseGuards(AdminTokenGuard)
  async deleteNode(@Param('id') id: string, @Res() res: Response) {
    try {
      await this.nodes.remove(id);
      return res.redirect(
        `/spadmin/nodes?flash=${encodeURIComponent('نود حذف شد')}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Delete failed';
      return res.redirect(
        `/spadmin/nodes?error=${encodeURIComponent(message)}`,
      );
    }
  }
}

function statusFa(status: string): string {
  switch (status) {
    case 'ONLINE':
      return 'آنلاین';
    case 'OFFLINE':
      return 'آفلاین';
    case 'ERROR':
      return 'خطا';
    default:
      return 'در انتظار نصب';
  }
}

function statusClass(status: string): string {
  switch (status) {
    case 'ONLINE':
      return 'ok';
    case 'OFFLINE':
    case 'ERROR':
      return 'err';
    default:
      return 'pending';
  }
}
