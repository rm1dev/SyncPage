import { createHash, randomInt, timingSafeEqual } from 'crypto';
import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isEdge, isMaster } from '../../config/role';
import { OutboxService } from '../sync/outbox.service';
import { enqueueSubmissionSync } from '../sync/submission-outbox';
import { WebhookService } from './webhook.service';
import { KavenegarService } from './kavenegar.service';
import { CategoryService } from '../categories/category.service';
import { PaypingService } from '../payments/payping.service';
import { ProductService } from '../payments/product.service';
import { CreateFormDto, UpdateFormDto } from './dto/form.dto';
import {
  safeForm,
  webhookBodyTemplate,
  webhookHeaders,
  webhookMethod,
} from './webhook-config';
import {
  normalizePartialOrderPayload,
  parseOrderQuantity,
  validateAndNormalizePayload,
  validateFormDefinition,
} from './form-validation';
import {
  extractPhoneFromPayload,
  findFormPhoneFieldDef,
  isValidPhoneNumber,
  resolveFormPhoneFieldName,
} from './phone.util';
import { normalizeDigits } from './webhook-template';
import { validateSync } from 'class-validator';

export interface WebhookInvocationFilter {
  status?: 'success' | 'failed';
  kind?: 'STANDARD' | 'ABANDONED_CART';
  formId?: string;
  q?: string;
}

export interface FailedWebhookFilter {
  type?: 'payment' | 'abandoned' | 'lead';
  formId?: string;
  q?: string;
}

@Injectable()
export class FormEngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly webhook: WebhookService,
    private readonly kavenegar: KavenegarService,
    private readonly categories: CategoryService,
    private readonly payping: PaypingService,
    private readonly products: ProductService,
  ) {}

  async list() {
    return (
      await this.prisma.form.findMany({
        orderBy: { updatedAt: 'desc' },
        include: { category: true },
      })
    ).map(safeForm);
  }

  listWithSubmissionCounts(q?: string) {
    const query = q?.trim();
    const where: Prisma.FormWhereInput | undefined = query
      ? {
          OR: [
            { title: { contains: query, mode: 'insensitive' } },
            { key: { contains: query, mode: 'insensitive' } },
            { slug: { contains: query, mode: 'insensitive' } },
            { category: { name: { contains: query, mode: 'insensitive' } } },
          ],
        }
      : undefined;

    return this.prisma.form.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      include: {
        category: true,
        _count: { select: { submissions: true } },
      },
    });
  }

  async getDashboardMetrics() {
    const [forms, edgeNodes] = await Promise.all([
      this.prisma.form.findMany({
        include: { _count: { select: { submissions: true } } },
      }),
      this.prisma.edgeNode.findMany({
        orderBy: { title: 'asc' },
        include: { _count: { select: { submissions: true } } },
      }),
    ]);

    const formsWithLeads = forms.filter(
      (form) => form._count.submissions > 0,
    ).length;
    const edgeLeads = edgeNodes.reduce(
      (total, node) => total + node._count.submissions,
      0,
    );

    return {
      formsWithLeads,
      formsWithoutLeads: forms.length - formsWithLeads,
      edgeLeads,
      edgeNodes: edgeNodes.map((node) => ({
        id: node.id,
        title: node.title,
        status: node.status,
        leadCount: node._count.submissions,
      })),
    };
  }

  async getById(id: string) {
    const form = await this.prisma.form.findUnique({
      where: { id },
      include: {
        category: true,
        formProducts: { include: { product: true } },
      },
    });
    if (!form) throw new NotFoundException('Form not found');
    return form;
  }

  async getByKey(key: string) {
    const form = await this.prisma.form.findUnique({
      where: { key },
      include: {
        category: true,
        formProducts: { include: { product: true } },
      },
    });
    if (!form) throw new NotFoundException('Form not found');
    return form;
  }

  async create(dto: CreateFormDto) {
    if (
      validateSync(Object.assign(new CreateFormDto(), dto), {
        validationError: { target: false, value: false },
      }).length
    ) {
      throw new BadRequestException('Invalid form configuration');
    }
    await this.categories.requireById(dto.categoryId);

    const profile = dto.profileId
      ? await this.prisma.integrationProfile.findUnique({
          where: { id: dto.profileId },
        })
      : null;
    if (dto.profileId && !profile) {
      throw new NotFoundException('پروفایل اتصال انتخاب‌شده یافت نشد');
    }

    const method = profile
      ? webhookMethod(profile.webhookMethod)
      : webhookMethod(dto.webhookMethod);
    const headers = profile
      ? webhookHeaders(profile.webhookHeaders ?? {})
      : webhookHeaders(
          dto.webhookHeaders === undefined ? {} : dto.webhookHeaders,
        );
    const bodyTemplate = profile
      ? profile.webhookBodyTemplate
      : webhookBodyTemplate(dto.webhookBodyTemplate);
    const webhookUrl = profile ? profile.webhookUrl : dto.webhookUrl || null;
    const googleSheetUrl = profile
      ? profile.googleSheetUrl
      : dto.googleSheetUrl || null;
    const googleSheetMeta = profile
      ? profile.googleSheetMeta
      : dto.googleSheetMeta || null;
    const productIds = [...new Set(dto.productIds || [])];
    const attachedProducts =
      productIds.length > 0
        ? await this.prisma.product.findMany({
            where: { id: { in: productIds } },
            select: { id: true, sku: true },
          })
        : [];

    const paymentEnabled = dto.paymentEnabled || false;
    const abandonedCartEnabled = paymentEnabled
      ? Boolean(dto.abandonedCartEnabled)
      : false;
    const abandonedProfile = dto.abandonedProfileId
      ? await this.prisma.integrationProfile.findUnique({
          where: { id: dto.abandonedProfileId },
        })
      : null;
    if (dto.abandonedProfileId && !abandonedProfile) {
      throw new NotFoundException('قالب اتصال سبد خرید رهاشده یافت نشد');
    }
    const abandonedMethod = abandonedProfile
      ? webhookMethod(abandonedProfile.webhookMethod)
      : webhookMethod(dto.abandonedWebhookMethod);
    const abandonedHeaders = abandonedProfile
      ? webhookHeaders(abandonedProfile.webhookHeaders ?? {})
      : webhookHeaders(
          dto.abandonedWebhookHeaders === undefined
            ? {}
            : dto.abandonedWebhookHeaders,
        );
    const abandonedBodyTemplate = abandonedProfile
      ? abandonedProfile.webhookBodyTemplate
      : webhookBodyTemplate(dto.abandonedWebhookBodyTemplate);
    const abandonedWebhookUrl = abandonedProfile
      ? abandonedProfile.webhookUrl
      : dto.abandonedWebhookUrl || null;

    validateFormDefinition({
      body: dto.body,
      otpField: dto.otpField || 'mobile',
      paymentEnabled,
      productIds,
      attachedProducts,
      webhookUrl,
      webhookMethod: method,
      webhookHeaders: headers,
      webhookBodyTemplate: bodyTemplate,
      abandonedCartEnabled,
      abandonedWebhookUrl,
      abandonedWebhookMethod: abandonedMethod,
      abandonedWebhookHeaders: abandonedHeaders,
      abandonedWebhookBodyTemplate: abandonedBodyTemplate,
    });

    return this.prisma
      .$transaction(async (tx) => {
        const form = await tx.form.create({
          data: {
            webhookMethod: method,
            webhookHeaders: headers,
            webhookBodyTemplate: bodyTemplate,
            sendUtmToWebhook: dto.sendUtmToWebhook ?? true,
            sendUtmToSheet: dto.sendUtmToSheet ?? true,
            title: dto.title,
            categoryId: dto.categoryId || null,
            key: dto.key,
            slug: dto.slug,
            body: dto.body as Prisma.InputJsonValue,
            webhookUrl,
            googleSheetUrl,
            googleSheetMeta: googleSheetMeta
              ? (googleSheetMeta as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            otpEnabled: dto.otpEnabled || false,
            otpField: dto.otpField || 'mobile',
            otpTemplate: dto.otpTemplate || 'verify',
            otpLength: dto.otpLength || 5,
            profileId: dto.profileId || null,
            paymentEnabled,
            abandonedCartEnabled,
            abandonedProfileId: dto.abandonedProfileId || null,
            abandonedWebhookUrl,
            abandonedWebhookMethod: abandonedMethod,
            abandonedWebhookHeaders: abandonedHeaders,
            abandonedWebhookBodyTemplate: abandonedBodyTemplate,
          },
          include: {
            category: true,
            formProducts: { include: { product: true } },
          },
        });

        if (productIds.length > 0) {
          await tx.formProduct.createMany({
            data: productIds.map((productId) => ({
              formId: form.id,
              productId,
            })),
            skipDuplicates: true,
          });
        }

        const updatedForm = await tx.form.findUniqueOrThrow({
          where: { id: form.id },
          include: {
            category: true,
            formProducts: { include: { product: true } },
          },
        });

        // تعریف فرم رو برای Edgeها می‌فرستیم
        if (isMaster()) {
          await this.enqueueFormUpsert(updatedForm, tx);
        }
        return updatedForm;
      })
      .catch((err) => {
        if (err instanceof HttpException) throw err;
        throw new BadRequestException('Could not save form configuration');
      });
  }

  async update(id: string, dto: UpdateFormDto) {
    if (
      validateSync(Object.assign(new UpdateFormDto(), dto), {
        validationError: { target: false, value: false },
      }).length
    ) {
      throw new BadRequestException('Invalid form configuration');
    }
    const existing = await this.getById(id);
    if (dto.categoryId !== undefined) {
      await this.categories.requireById(dto.categoryId);
    }

    const nextProfileId =
      dto.profileId !== undefined ? dto.profileId || null : existing.profileId;
    const profile = nextProfileId
      ? await this.prisma.integrationProfile.findUnique({
          where: { id: nextProfileId },
        })
      : null;
    if (nextProfileId && !profile) {
      throw new NotFoundException('پروفایل اتصال انتخاب‌شده یافت نشد');
    }

    const method = profile
      ? webhookMethod(profile.webhookMethod)
      : dto.webhookMethod === undefined
        ? webhookMethod(existing.webhookMethod)
        : webhookMethod(dto.webhookMethod);
    const headers = profile
      ? webhookHeaders(profile.webhookHeaders ?? {})
      : dto.webhookHeaders === undefined
        ? webhookHeaders(existing.webhookHeaders ?? {})
        : webhookHeaders(dto.webhookHeaders);
    const bodyTemplate = profile
      ? profile.webhookBodyTemplate
      : dto.webhookBodyTemplate === undefined
        ? existing.webhookBodyTemplate
        : webhookBodyTemplate(dto.webhookBodyTemplate);
    const nextWebhookUrl = profile
      ? profile.webhookUrl
      : dto.webhookUrl !== undefined
        ? dto.webhookUrl || null
        : existing.webhookUrl;
    const nextGoogleSheetUrl = profile
      ? profile.googleSheetUrl
      : dto.googleSheetUrl !== undefined
        ? dto.googleSheetUrl || null
        : existing.googleSheetUrl;
    const nextGoogleSheetMeta = profile
      ? profile.googleSheetMeta
      : dto.googleSheetMeta !== undefined
        ? dto.googleSheetMeta
        : existing.googleSheetMeta;

    const nextBody = dto.body !== undefined ? dto.body : existing.body;
    const nextOtpField =
      dto.otpField !== undefined
        ? dto.otpField || 'mobile'
        : existing.otpField || 'mobile';
    const nextPaymentEnabled =
      dto.paymentEnabled !== undefined
        ? dto.paymentEnabled
        : existing.paymentEnabled;
    const nextAbandonedCartEnabled = nextPaymentEnabled
      ? dto.abandonedCartEnabled !== undefined
        ? dto.abandonedCartEnabled
        : existing.abandonedCartEnabled
      : false;
    const nextAbandonedProfileId =
      dto.abandonedProfileId !== undefined
        ? dto.abandonedProfileId || null
        : existing.abandonedProfileId;
    const abandonedProfile = nextAbandonedProfileId
      ? await this.prisma.integrationProfile.findUnique({
          where: { id: nextAbandonedProfileId },
        })
      : null;
    if (nextAbandonedProfileId && !abandonedProfile) {
      throw new NotFoundException('قالب اتصال سبد خرید رهاشده یافت نشد');
    }
    const nextAbandonedMethod = abandonedProfile
      ? webhookMethod(abandonedProfile.webhookMethod)
      : dto.abandonedWebhookMethod === undefined
        ? webhookMethod(existing.abandonedWebhookMethod)
        : webhookMethod(dto.abandonedWebhookMethod);
    const nextAbandonedHeaders = abandonedProfile
      ? webhookHeaders(abandonedProfile.webhookHeaders ?? {})
      : dto.abandonedWebhookHeaders === undefined
        ? webhookHeaders(existing.abandonedWebhookHeaders ?? {})
        : webhookHeaders(dto.abandonedWebhookHeaders);
    const nextAbandonedBodyTemplate = abandonedProfile
      ? abandonedProfile.webhookBodyTemplate
      : dto.abandonedWebhookBodyTemplate === undefined
        ? existing.abandonedWebhookBodyTemplate
        : webhookBodyTemplate(dto.abandonedWebhookBodyTemplate);
    const nextAbandonedWebhookUrl = abandonedProfile
      ? abandonedProfile.webhookUrl
      : dto.abandonedWebhookUrl !== undefined
        ? dto.abandonedWebhookUrl || null
        : existing.abandonedWebhookUrl;

    const nextProductIds =
      dto.productIds !== undefined
        ? [...new Set(dto.productIds)]
        : existing.formProducts.map((fp) => fp.productId);
    const attachedProducts =
      nextProductIds.length > 0
        ? await this.prisma.product.findMany({
            where: { id: { in: nextProductIds } },
            select: { id: true, sku: true },
          })
        : [];

    validateFormDefinition({
      body: nextBody,
      otpField: nextOtpField,
      paymentEnabled: nextPaymentEnabled,
      productIds: nextProductIds,
      attachedProducts,
      webhookUrl: nextWebhookUrl,
      webhookMethod: method,
      webhookHeaders: headers,
      webhookBodyTemplate: bodyTemplate,
      abandonedCartEnabled: nextAbandonedCartEnabled,
      abandonedWebhookUrl: nextAbandonedWebhookUrl,
      abandonedWebhookMethod: nextAbandonedMethod,
      abandonedWebhookHeaders: nextAbandonedHeaders,
      abandonedWebhookBodyTemplate: nextAbandonedBodyTemplate,
    });

    return this.prisma
      .$transaction(async (tx) => {
        await tx.form.update({
          where: { id },
          data: {
            webhookMethod: method,
            webhookHeaders: headers,
            webhookBodyTemplate: bodyTemplate,
            webhookUrl: nextWebhookUrl,
            googleSheetUrl: nextGoogleSheetUrl,
            googleSheetMeta: nextGoogleSheetMeta
              ? (nextGoogleSheetMeta as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            ...(dto.title !== undefined ? { title: dto.title } : {}),
            ...(dto.categoryId !== undefined
              ? { categoryId: dto.categoryId || null }
              : {}),
            ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
            ...(dto.body !== undefined
              ? { body: dto.body as Prisma.InputJsonValue }
              : {}),
            ...(dto.otpEnabled !== undefined
              ? { otpEnabled: dto.otpEnabled }
              : {}),
            ...(dto.otpField !== undefined
              ? { otpField: dto.otpField || 'mobile' }
              : {}),
            ...(dto.otpTemplate !== undefined
              ? { otpTemplate: dto.otpTemplate || 'verify' }
              : {}),
            ...(dto.otpLength !== undefined
              ? { otpLength: dto.otpLength }
              : {}),
            ...(dto.sendUtmToWebhook !== undefined
              ? { sendUtmToWebhook: dto.sendUtmToWebhook }
              : {}),
            ...(dto.sendUtmToSheet !== undefined
              ? { sendUtmToSheet: dto.sendUtmToSheet }
              : {}),
            ...(dto.profileId !== undefined
              ? { profileId: dto.profileId || null }
              : {}),
            ...(dto.paymentEnabled !== undefined
              ? { paymentEnabled: dto.paymentEnabled }
              : {}),
            abandonedCartEnabled: nextAbandonedCartEnabled,
            abandonedProfileId: nextAbandonedProfileId,
            abandonedWebhookUrl: nextAbandonedWebhookUrl,
            abandonedWebhookMethod: nextAbandonedMethod,
            abandonedWebhookHeaders: nextAbandonedHeaders,
            abandonedWebhookBodyTemplate: nextAbandonedBodyTemplate,
          },
        });

        if (dto.productIds !== undefined) {
          await tx.formProduct.deleteMany({ where: { formId: id } });
          if (nextProductIds.length > 0) {
            await tx.formProduct.createMany({
              data: nextProductIds.map((productId) => ({
                formId: id,
                productId,
              })),
              skipDuplicates: true,
            });
          }
        }

        const updatedForm = await tx.form.findUniqueOrThrow({
          where: { id },
          include: {
            category: true,
            formProducts: { include: { product: true } },
          },
        });
        if (isMaster()) {
          await this.enqueueFormUpsert(updatedForm, tx);
        }
        return updatedForm;
      })
      .catch((err) => {
        if (err instanceof HttpException) throw err;
        throw new BadRequestException('Could not save form configuration');
      });
  }

  async remove(id: string) {
    const form = await this.getById(id);

    await this.prisma.$transaction(async (tx) => {
      await tx.form.delete({ where: { id } });
      await tx.syncTombstone.create({
        data: { entityType: 'FORM', entityKey: form.key },
      });
      if (isMaster()) {
        await tx.outboxEvent.create({
          data: {
            eventType: 'form.sync',
            idempotencyKey: `form:delete:${form.key}:${Date.now()}`,
            payload: { action: 'delete', key: form.key },
          },
        });
      }
    });

    return { deleted: true };
  }

  private extractDraftRefs(rawPayload: Record<string, unknown>) {
    const draftSubmissionId =
      typeof rawPayload.submissionId === 'string' &&
      rawPayload.submissionId.trim()
        ? rawPayload.submissionId.trim()
        : undefined;
    const draftOrderId =
      typeof rawPayload.orderId === 'string' && rawPayload.orderId.trim()
        ? rawPayload.orderId.trim()
        : undefined;
    const cleanRaw = { ...rawPayload };
    delete cleanRaw.submissionId;
    delete cleanRaw.orderId;
    return { draftSubmissionId, draftOrderId, cleanRaw };
  }

  async createOrder(key: string, rawPayload: Record<string, unknown>) {
    const form = await this.getByKey(key);
    if (!form.paymentEnabled) {
      throw new BadRequestException('پرداخت آنلاین برای این فرم فعال نیست');
    }

    const { draftSubmissionId, draftOrderId, cleanRaw } =
      this.extractDraftRefs(rawPayload);
    const payload = normalizePartialOrderPayload(form.body, cleanRaw);

    const phone = extractPhoneFromPayload(form, payload);
    if (!phone) {
      throw new BadRequestException('وارد کردن شماره موبایل الزامی است');
    }

    const phoneFieldDef = findFormPhoneFieldDef(form);
    const phonePattern =
      phoneFieldDef &&
      typeof phoneFieldDef.pattern === 'string' &&
      phoneFieldDef.pattern.trim() !== ''
        ? phoneFieldDef.pattern.trim()
        : null;
    if (!isValidPhoneNumber(phone.normalized)) {
      throw new BadRequestException('شماره موبایل واردشده معتبر نیست');
    }
    if (phonePattern) {
      const re = new RegExp(phonePattern);
      if (
        !re.test(phone.normalized) &&
        (!phone.canonical || !re.test(phone.canonical))
      ) {
        throw new BadRequestException('شماره موبایل واردشده معتبر نیست');
      }
    }

    const phoneFieldName = resolveFormPhoneFieldName(form);
    const storedPhone = phone.canonical || phone.normalized;
    const order = await this.resolvePaymentOrder(form, payload);
    const finalPayload: Record<string, unknown> = {
      ...payload,
      ...(phone.fieldName !== phoneFieldName
        ? { [phone.fieldName]: storedPhone }
        : {}),
      [phoneFieldName]: storedPhone,
      productId: order.product.id,
      quantity: order.quantity,
    };

    const edgeNodeId = process.env.EDGE_NODE_ID || null;
    const localEdgeNodeId = isEdge() ? null : edgeNodeId;

    const { submission, payment } = await this.prisma.$transaction(
      async (tx) => {
        const draftPayment =
          draftOrderId || draftSubmissionId
            ? await tx.payment.findFirst({
                where: {
                  ...(draftOrderId
                    ? { id: draftOrderId }
                    : { submissionId: draftSubmissionId }),
                  formId: form.id,
                  status: 'PENDING',
                  payCode: null,
                },
                include: { submission: true },
              })
            : null;

        if (draftPayment) {
          const existingPayload =
            draftPayment.submission.payload &&
            typeof draftPayment.submission.payload === 'object' &&
            !Array.isArray(draftPayment.submission.payload)
              ? (draftPayment.submission.payload as Record<string, unknown>)
              : {};
          const mergedPayload = { ...existingPayload, ...finalPayload };
          const updatedSubmission = await tx.formSubmission.update({
            where: { id: draftPayment.submissionId },
            data: {
              payload: mergedPayload as Prisma.InputJsonValue,
              syncVersion: { increment: 1 },
            },
          });
          const updatedPayment = await tx.payment.update({
            where: { id: draftPayment.id },
            data: {
              productId: order.product.id,
              quantity: order.quantity,
              unitPrice: order.unitPrice,
              unitSpecialPrice: order.unitSpecialPrice,
              amount: order.amount,
            },
          });
          if (isEdge()) {
            await enqueueSubmissionSync(
              tx,
              updatedSubmission,
              form.key,
              edgeNodeId,
              updatedPayment,
            );
          }
          return { submission: updatedSubmission, payment: updatedPayment };
        }

        const createdSubmission = await tx.formSubmission.create({
          data: {
            formId: form.id,
            edgeNodeId: localEdgeNodeId,
            payload: finalPayload as Prisma.InputJsonValue,
            otpStatus: form.otpEnabled ? 'UNVERIFIED' : 'NOT_REQUIRED',
          },
        });
        const createdPayment = await tx.payment.create({
          data: {
            submissionId: createdSubmission.id,
            formId: form.id,
            productId: order.product.id,
            edgeNodeId: localEdgeNodeId,
            quantity: order.quantity,
            unitPrice: order.unitPrice,
            unitSpecialPrice: order.unitSpecialPrice,
            amount: order.amount,
            status: 'PENDING',
          },
        });
        if (isEdge()) {
          await enqueueSubmissionSync(
            tx,
            createdSubmission,
            form.key,
            edgeNodeId,
            createdPayment,
          );
        }
        return { submission: createdSubmission, payment: createdPayment };
      },
    );

    return {
      ok: true,
      orderId: payment.id,
      paymentId: payment.id,
      submissionId: submission.id,
      invoiceNumber: payment.invoiceNumber,
      productId: order.product.id,
      quantity: order.quantity,
      amount: order.amount,
      status: payment.status,
    };
  }

  async requestOtp(
    key: string,
    rawPayload: Record<string, unknown>,
  ): Promise<{ ok: true; submissionId: string; expiresAt: string }> {
    const form = await this.getByKey(key);
    if (!form.otpEnabled) {
      throw new BadRequestException('OTP is not enabled for this form');
    }

    const { draftSubmissionId, draftOrderId, cleanRaw } =
      this.extractDraftRefs(rawPayload);
    let payload = validateAndNormalizePayload(form.body, cleanRaw);

    const otpField = form.otpField || 'mobile';
    const mobile = this.normalizeMobile(payload[otpField]);
    if (!mobile) {
      throw new BadRequestException(`Field "${otpField}" is required`);
    }

    let paymentOrder: Awaited<
      ReturnType<FormEngineService['resolvePaymentOrder']>
    > | null = null;
    if (form.paymentEnabled) {
      paymentOrder = await this.resolvePaymentOrder(form, payload);
      payload = {
        ...payload,
        productId: paymentOrder.product.id,
        quantity: paymentOrder.quantity,
      };
    }

    const length = form.otpLength || 5;
    const code = this.createOtpCode(length);
    const expiresAt = new Date(Date.now() + 2 * 60 * 1000);
    const edgeNodeId = process.env.EDGE_NODE_ID || null;
    // روی Edge جدول EdgeNode خالی است و رابطه FK نقض می‌شود؛ شناسه نود فقط در Outbox به Master ارسال می‌شود
    const localEdgeNodeId = isEdge() ? null : edgeNodeId;
    const safePayload = { ...payload, [otpField]: mobile };

    const submission = await this.prisma.$transaction(async (tx) => {
      if (form.paymentEnabled && paymentOrder && (draftOrderId || draftSubmissionId)) {
        const draftPayment = await tx.payment.findFirst({
          where: {
            ...(draftOrderId
              ? { id: draftOrderId }
              : { submissionId: draftSubmissionId }),
            formId: form.id,
            status: 'PENDING',
            payCode: null,
            submission: { is: { otpStatus: 'UNVERIFIED' } },
          },
          include: { submission: true },
        });

        if (draftPayment) {
          const existingPayload =
            draftPayment.submission.payload &&
            typeof draftPayment.submission.payload === 'object' &&
            !Array.isArray(draftPayment.submission.payload)
              ? (draftPayment.submission.payload as Record<string, unknown>)
              : {};
          const mergedPayload = { ...existingPayload, ...safePayload };
          const updatedSubmission = await tx.formSubmission.update({
            where: { id: draftPayment.submissionId },
            data: {
              payload: mergedPayload as Prisma.InputJsonValue,
              syncVersion: { increment: 1 },
            },
          });
          const updatedPayment = await tx.payment.update({
            where: { id: draftPayment.id },
            data: {
              productId: paymentOrder.product.id,
              quantity: paymentOrder.quantity,
              unitPrice: paymentOrder.unitPrice,
              unitSpecialPrice: paymentOrder.unitSpecialPrice,
              amount: paymentOrder.amount,
            },
          });
          await tx.otpChallenge.upsert({
            where: { submissionId: updatedSubmission.id },
            create: {
              submissionId: updatedSubmission.id,
              mobile,
              codeHash: this.hashOtp(code),
              expiresAt,
            },
            update: {
              mobile,
              codeHash: this.hashOtp(code),
              expiresAt,
              verifiedAt: null,
              attempts: 0,
            },
          });
          if (isEdge()) {
            await enqueueSubmissionSync(
              tx,
              updatedSubmission,
              form.key,
              edgeNodeId,
              updatedPayment,
            );
          }
          return updatedSubmission;
        }
      }

      const created = await tx.formSubmission.create({
        data: {
          formId: form.id,
          edgeNodeId: localEdgeNodeId,
          payload: safePayload as Prisma.InputJsonValue,
          otpStatus: 'UNVERIFIED',
        },
      });

      await tx.otpChallenge.create({
        data: {
          submissionId: created.id,
          mobile,
          codeHash: this.hashOtp(code),
          expiresAt,
        },
      });

      if (isEdge()) {
        await enqueueSubmissionSync(tx, created, form.key, edgeNodeId);
      }

      return created;
    });

    await this.kavenegar.sendLookupOtp(
      mobile,
      code,
      form.otpTemplate || 'verify',
    );

    if (!isEdge() && !form.paymentEnabled) {
      void this.dispatchSubmission(form, submission);
    }

    return {
      ok: true,
      submissionId: submission.id,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verifyOtp(
    key: string,
    submissionId: string,
    code: string,
    originHost?: string,
  ) {
    const form = await this.getByKey(key);
    if (!form.otpEnabled) {
      throw new BadRequestException('OTP is not enabled for this form');
    }
    if (!submissionId || !code?.trim()) {
      throw new BadRequestException('submissionId and code are required');
    }

    const edgeNodeId = process.env.EDGE_NODE_ID || null;
    const result = await this.prisma.$transaction(async (tx) => {
      const challenge = await tx.otpChallenge.findUnique({
        where: { submissionId },
        include: { submission: true },
      });
      if (!challenge || challenge.submission.formId !== form.id) {
        throw new NotFoundException('OTP challenge not found');
      }

      if (
        challenge.verifiedAt ||
        challenge.submission.otpStatus === 'VERIFIED'
      ) {
        return { submission: challenge.submission, wasVerified: false };
      }
      if (challenge.expiresAt <= new Date()) {
        throw new BadRequestException('OTP has expired');
      }

      if (!this.matchesOtp(code, challenge.codeHash)) {
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: { attempts: { increment: 1 } },
        });
        throw new BadRequestException('Invalid OTP code');
      }

      const verifiedAt = new Date();
      const transitioned = await tx.formSubmission.updateMany({
        where: { id: submissionId, otpStatus: 'UNVERIFIED' },
        data: {
          otpStatus: 'VERIFIED',
          verifiedAt,
          syncVersion: { increment: 1 },
        },
      });
      if (!transitioned.count) {
        const current = await tx.formSubmission.findUniqueOrThrow({
          where: { id: submissionId },
        });
        return { submission: current, wasVerified: false };
      }

      const submission = await tx.formSubmission.findUniqueOrThrow({
        where: { id: submissionId },
      });
      await tx.otpChallenge.update({
        where: { id: challenge.id },
        data: { verifiedAt, codeHash: '' },
      });

      if (isEdge()) {
        await enqueueSubmissionSync(tx, submission, form.key, edgeNodeId);
      }

      return { submission, wasVerified: true };
    });

    if (result.wasVerified && form.paymentEnabled) {
      const payloadObj = result.submission.payload as Record<string, unknown>;
      const order = await this.resolvePaymentOrder(form, payloadObj);

      let rawDomain = process.env.DOMAIN || originHost || 'land.sikaap.com';
      if (
        rawDomain.includes('localhost') ||
        rawDomain.startsWith('127.0.0.1')
      ) {
        rawDomain = 'land.sikaap.com';
      }
      const domain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
      const returnUrl = `https://${domain}/${form.slug}/verify`;

      const localEdgeNodeId = isEdge() ? null : edgeNodeId;
      const payment = await this.prisma.payment.upsert({
        where: { submissionId: result.submission.id },
        create: {
          submissionId: result.submission.id,
          formId: form.id,
          productId: order.product.id,
          edgeNodeId: localEdgeNodeId,
          quantity: order.quantity,
          unitPrice: order.unitPrice,
          unitSpecialPrice: order.unitSpecialPrice,
          amount: order.amount,
          status: 'PENDING',
        },
        update: {
          productId: order.product.id,
          quantity: order.quantity,
          unitPrice: order.unitPrice,
          unitSpecialPrice: order.unitSpecialPrice,
          amount: order.amount,
        },
      });

      const qtySuffix = order.quantity > 1 ? ` (${order.quantity} عدد)` : '';
      const payResult = await this.payping.createPayment({
        amount: order.amount,
        returnUrl,
        clientRefId: payment.id,
        isReversible: true,
        payerIdentity: (result.submission.payload as any)?.[
          form.otpField || 'mobile'
        ],
        description: `پرداخت سفارش ${order.product.title}${qtySuffix} (${form.title})`,
      });

      await this.prisma.$transaction(async (tx) => {
        const updatedPayment = await tx.payment.update({
          where: { id: payment.id },
          data: {
            payCode: payResult.code,
            clientRefId: payment.id,
          },
        });
        if (isEdge()) {
          const updatedSubmission = await tx.formSubmission.update({
            where: { id: result.submission.id },
            data: { syncVersion: { increment: 1 } },
          });
          await enqueueSubmissionSync(
            tx,
            updatedSubmission,
            form.key,
            edgeNodeId,
            updatedPayment,
          );
        }
      });

      return {
        ok: true,
        submissionId: result.submission.id,
        otpStatus: result.submission.otpStatus,
        paymentUrl: payResult.paymentUrl,
        code: payResult.code,
      };
    }

    if (result.wasVerified && !isEdge() && !form.paymentEnabled) {
      void this.dispatchSubmission(form, result.submission);
    }

    return {
      ok: true,
      submissionId: result.submission.id,
      otpStatus: result.submission.otpStatus,
    };
  }

  async submit(
    key: string,
    rawPayload: Record<string, unknown>,
    originHost?: string,
  ) {
    const form = await this.getByKey(key);
    if (form.otpEnabled) {
      throw new BadRequestException(
        'Use the OTP request and verification flow for this form',
      );
    }

    const { draftSubmissionId, draftOrderId, cleanRaw } =
      this.extractDraftRefs(rawPayload);
    const payload = validateAndNormalizePayload(form.body, cleanRaw);
    const edgeNodeId = process.env.EDGE_NODE_ID || null;
    const localEdgeNodeId = isEdge() ? null : edgeNodeId;

    if (form.paymentEnabled) {
      const order = await this.resolvePaymentOrder(form, payload);

      const { submission, payment } = await this.prisma.$transaction(
        async (tx) => {
          const draftPayment =
            draftOrderId || draftSubmissionId
              ? await tx.payment.findFirst({
                  where: {
                    ...(draftOrderId
                      ? { id: draftOrderId }
                      : { submissionId: draftSubmissionId }),
                    formId: form.id,
                    status: 'PENDING',
                    payCode: null,
                  },
                  include: { submission: true },
                })
              : null;

          if (draftPayment) {
            const existingPayload =
              draftPayment.submission.payload &&
              typeof draftPayment.submission.payload === 'object' &&
              !Array.isArray(draftPayment.submission.payload)
                ? (draftPayment.submission.payload as Record<string, unknown>)
                : {};
            const mergedPayload = { ...existingPayload, ...payload };
            const updatedSubmission = await tx.formSubmission.update({
              where: { id: draftPayment.submissionId },
              data: {
                payload: mergedPayload as Prisma.InputJsonValue,
                syncVersion: { increment: 1 },
              },
            });
            const updatedPayment = await tx.payment.update({
              where: { id: draftPayment.id },
              data: {
                productId: order.product.id,
                quantity: order.quantity,
                unitPrice: order.unitPrice,
                unitSpecialPrice: order.unitSpecialPrice,
                amount: order.amount,
              },
            });
            if (isEdge()) {
              await enqueueSubmissionSync(
                tx,
                updatedSubmission,
                form.key,
                edgeNodeId,
                updatedPayment,
              );
            }
            return { submission: updatedSubmission, payment: updatedPayment };
          }

          const created = await tx.formSubmission.create({
            data: {
              formId: form.id,
              edgeNodeId: localEdgeNodeId,
              payload: payload as Prisma.InputJsonValue,
              otpStatus: 'NOT_REQUIRED',
            },
          });

          const createdPayment = await tx.payment.create({
            data: {
              submissionId: created.id,
              formId: form.id,
              productId: order.product.id,
              edgeNodeId: localEdgeNodeId,
              quantity: order.quantity,
              unitPrice: order.unitPrice,
              unitSpecialPrice: order.unitSpecialPrice,
              amount: order.amount,
              status: 'PENDING',
            },
          });

          if (isEdge()) {
            await enqueueSubmissionSync(
              tx,
              created,
              form.key,
              edgeNodeId,
              createdPayment,
            );
          }

          return { submission: created, payment: createdPayment };
        },
      );

      let rawDomain = process.env.DOMAIN || originHost || 'land.sikaap.com';
      if (
        rawDomain.includes('localhost') ||
        rawDomain.startsWith('127.0.0.1')
      ) {
        rawDomain = 'land.sikaap.com';
      }
      const domain = rawDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
      const returnUrl = `https://${domain}/${form.slug}/verify`;

      const otpField = form.otpField || 'mobile';
      const payerMobile =
        typeof payload[otpField] === 'string'
          ? String(payload[otpField])
          : typeof payload.mobile === 'string'
            ? String(payload.mobile)
            : typeof payload.phone === 'string'
              ? String(payload.phone)
              : undefined;

      const payerName =
        typeof payload.fullName === 'string'
          ? String(payload.fullName)
          : typeof payload.name === 'string'
            ? String(payload.name)
            : undefined;

      const qtySuffix = order.quantity > 1 ? ` (${order.quantity} عدد)` : '';
      const payResult = await this.payping.createPayment({
        amount: order.amount,
        returnUrl,
        clientRefId: payment.id,
        isReversible: true,
        payerIdentity: payerMobile,
        payerName,
        description: `پرداخت سفارش ${order.product.title}${qtySuffix} (${form.title})`,
      });

      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          payCode: payResult.code,
          clientRefId: payment.id,
        },
      });

      return {
        ok: true,
        submissionId: submission.id,
        paymentUrl: payResult.paymentUrl,
        code: payResult.code,
      };
    }

    const submission = await this.prisma.$transaction(async (tx) => {
      const created = await tx.formSubmission.create({
        data: {
          formId: form.id,
          edgeNodeId: localEdgeNodeId,
          payload: payload as Prisma.InputJsonValue,
          otpStatus: 'NOT_REQUIRED',
        },
      });
      if (isEdge()) {
        await enqueueSubmissionSync(tx, created, form.key, edgeNodeId);
      }
      return created;
    });

    if (!isEdge()) {
      void this.dispatchSubmission(form, submission);
    }
    return submission;
  }

  private async resolvePaymentOrder(
    form: {
      formProducts: Array<{ productId: string }>;
    },
    payload: Record<string, unknown>,
  ) {
    let productId =
      typeof payload.productId === 'string' && payload.productId.trim()
        ? payload.productId.trim()
        : undefined;

    if (form.formProducts.length === 1) {
      if (productId && productId !== form.formProducts[0].productId) {
        throw new BadRequestException(
          'محصول انتخابی به این فرم اختصاص داده نشده است',
        );
      }
      productId = form.formProducts[0].productId;
    } else if (form.formProducts.length > 1) {
      if (!productId) {
        throw new BadRequestException(
          'ارسال شناسه محصول (productId) جهت پرداخت آنلاین الزامی است',
        );
      }
      if (!form.formProducts.some((fp) => fp.productId === productId)) {
        throw new BadRequestException(
          'محصول انتخابی به این فرم اختصاص داده نشده است',
        );
      }
    } else if (!productId) {
      throw new BadRequestException(
        'ارسال شناسه محصول (productId) جهت پرداخت آنلاین الزامی است',
      );
    }

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });
    if (!product) {
      throw new BadRequestException('محصول انتخابی معتبر نیست یا یافت نشد');
    }

    const quantity = parseOrderQuantity(payload.quantity);
    const unitPrice = product.price;
    const unitSpecialPrice = product.specialPrice ?? null;
    const unitFinalPrice = this.products.finalPrice(product);
    const amount = unitFinalPrice * quantity;
    if (
      !Number.isSafeInteger(amount) ||
      amount < 100 ||
      amount > 2_000_000_000
    ) {
      throw new BadRequestException(
        'مبلغ کل سفارش خارج از محدوده مجاز درگاه پرداخت است',
      );
    }

    return { product, quantity, unitPrice, unitSpecialPrice, amount };
  }

  private normalizeMobile(value: unknown) {
    const raw = typeof value === 'string' ? value : '';
    return normalizeDigits(raw)
      .trim()
      .replace(/[\s()-]/g, '');
  }

  private createOtpCode(length: number) {
    const min = Math.pow(10, length - 1);
    const max = Math.pow(10, length);
    return randomInt(min, max).toString();
  }

  private hashOtp(code: string) {
    return createHash('sha256').update(code).digest('hex');
  }

  private matchesOtp(code: string, expectedHash: string) {
    const actual = Buffer.from(this.hashOtp(code));
    const expected = Buffer.from(expectedHash);
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }

  private async dispatchSubmission(
    form: Parameters<WebhookService['dispatch']>[0],
    submission: { id: string; payload: Prisma.JsonValue; createdAt: Date },
  ) {
    try {
      await this.webhook.dispatch(form, {
        id: submission.id,
        payload: submission.payload as Record<string, unknown>,
        createdAt: submission.createdAt,
      });
    } catch (err) {
      console.error('Error dispatching webhook in background');
    }
  }

  async listWebhookInvocations(
    page?: number,
    pageSize?: number,
    filter: WebhookInvocationFilter = {},
  ) {
    const baseWhere: Prisma.WebhookInvocationWhereInput = {};
    if (filter.formId) {
      baseWhere.submission = { formId: filter.formId };
    }
    const search = filter.q?.trim();
    if (search) {
      baseWhere.OR = [
        { requestUrl: { contains: search, mode: 'insensitive' } },
        { requestBody: { contains: search, mode: 'insensitive' } },
        { responseBody: { contains: search, mode: 'insensitive' } },
        { error: { contains: search, mode: 'insensitive' } },
        { submissionId: { contains: search, mode: 'insensitive' } },
        {
          submission: {
            form: { title: { contains: search, mode: 'insensitive' } },
          },
        },
        {
          submission: {
            form: { key: { contains: search, mode: 'insensitive' } },
          },
        },
      ];
    }

    const where: Prisma.WebhookInvocationWhereInput = { ...baseWhere };
    if (filter.status === 'success') {
      where.success = true;
    } else if (filter.status === 'failed') {
      where.success = false;
    }
    if (filter.kind) {
      baseWhere.kind = filter.kind;
      where.kind = filter.kind;
    }

    const include = {
      submission: {
        include: {
          form: {
            select: {
              id: true,
              title: true,
              key: true,
              slug: true,
              webhookMethod: true,
              abandonedWebhookMethod: true,
            },
          },
          edgeNode: { select: { title: true } },
          payment: {
            select: {
              invoiceNumber: true,
              amount: true,
              refId: true,
              status: true,
            },
          },
        },
      },
    } satisfies Prisma.WebhookInvocationInclude;

    if (page !== undefined && pageSize !== undefined) {
      const skip = (page - 1) * pageSize;
      const [total, items, allTotal, successCount] =
        await this.prisma.$transaction([
          this.prisma.webhookInvocation.count({ where }),
          this.prisma.webhookInvocation.findMany({
            where,
            include,
            orderBy: { createdAt: 'desc' },
            skip,
            take: pageSize,
          }),
          this.prisma.webhookInvocation.count({ where: baseWhere }),
          this.prisma.webhookInvocation.count({
            where: { ...baseWhere, success: true },
          }),
        ]);

      return {
        items,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        stats: {
          total: allTotal,
          successCount,
          failedCount: Math.max(0, allTotal - successCount),
        },
      };
    }

    const [items, allTotal, successCount] = await this.prisma.$transaction([
      this.prisma.webhookInvocation.findMany({
        where,
        include,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.webhookInvocation.count({ where: baseWhere }),
      this.prisma.webhookInvocation.count({
        where: { ...baseWhere, success: true },
      }),
    ]);

    return {
      items,
      pagination: {
        page: 1,
        pageSize: items.length,
        total: items.length,
        totalPages: 1,
      },
      stats: {
        total: allTotal,
        successCount,
        failedCount: Math.max(0, allTotal - successCount),
      },
    };
  }

  async listFailedWebhooks(
    page?: number,
    pageSize?: number,
    filter: FailedWebhookFilter = {},
  ) {
    const failedStateOr: Prisma.FormSubmissionWhereInput[] = [
      { webhookStatus: 'FAILED' },
      {
        abandonedWebhookStatus: 'FAILED',
        NOT: { payment: { is: { status: 'COMPLETED' } } },
      },
    ];
    const baseAnd: Prisma.FormSubmissionWhereInput[] = [{ OR: failedStateOr }];
    if (filter.formId) {
      baseAnd.push({ formId: filter.formId });
    }

    const search = filter.q?.trim();
    if (search) {
      const orConditions: Prisma.FormSubmissionWhereInput[] = [
        { id: { contains: search, mode: 'insensitive' } },
        { webhookLastError: { contains: search, mode: 'insensitive' } },
        { abandonedWebhookLastError: { contains: search, mode: 'insensitive' } },
        { form: { title: { contains: search, mode: 'insensitive' } } },
        { form: { key: { contains: search, mode: 'insensitive' } } },
        {
          payment: { is: { refId: { contains: search, mode: 'insensitive' } } },
        },
        {
          webhookInvocations: {
            some: {
              OR: [
                { requestUrl: { contains: search, mode: 'insensitive' } },
                { requestBody: { contains: search, mode: 'insensitive' } },
                { responseBody: { contains: search, mode: 'insensitive' } },
                { error: { contains: search, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];

      if (/^\d+$/.test(search)) {
        const numeric = Number(search);
        if (
          Number.isSafeInteger(numeric) &&
          numeric > 0 &&
          numeric <= 2147483647
        ) {
          orConditions.push({ payment: { is: { invoiceNumber: numeric } } });
        }
      }

      baseAnd.push({ OR: orConditions });
    }

    const baseWhere: Prisma.FormSubmissionWhereInput = { AND: baseAnd };
    const whereAnd: Prisma.FormSubmissionWhereInput[] = [...baseAnd];
    if (filter.type === 'abandoned') {
      whereAnd.push({
        abandonedWebhookStatus: 'FAILED',
        NOT: { payment: { is: { status: 'COMPLETED' } } },
      });
    } else if (filter.type === 'payment') {
      whereAnd.push({
        webhookStatus: 'FAILED',
        payment: { isNot: null },
      });
    } else if (filter.type === 'lead') {
      whereAnd.push({
        webhookStatus: 'FAILED',
        payment: { is: null },
      });
    }
    const where: Prisma.FormSubmissionWhereInput = { AND: whereAnd };

    const include = {
      form: {
        select: {
          id: true,
          title: true,
          key: true,
          slug: true,
          webhookMethod: true,
          abandonedWebhookMethod: true,
          paymentEnabled: true,
        },
      },
      edgeNode: { select: { title: true, host: true } },
      payment: {
        select: {
          invoiceNumber: true,
          amount: true,
          quantity: true,
          refId: true,
          status: true,
          product: { select: { title: true, sku: true } },
        },
      },
      webhookInvocations: {
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          kind: true,
          attempt: true,
          requestUrl: true,
          requestBody: true,
          responseStatus: true,
          responseBody: true,
          responseHeaders: true,
          error: true,
          durationMs: true,
          createdAt: true,
        },
      },
    } satisfies Prisma.FormSubmissionInclude;

    const isPaginated = page !== undefined && pageSize !== undefined;
    const [
      total,
      items,
      allTotal,
      paymentCount,
      abandonedCount,
      leadCount,
      distinctForms,
      attemptAgg,
    ] = await this.prisma.$transaction([
      this.prisma.formSubmission.count({ where }),
      this.prisma.formSubmission.findMany({
        where,
        include,
        orderBy: { updatedAt: 'desc' },
        skip: isPaginated ? (page - 1) * pageSize : undefined,
        take: isPaginated ? pageSize : undefined,
      }),
      this.prisma.formSubmission.count({ where: baseWhere }),
      this.prisma.formSubmission.count({
        where: {
          AND: [...baseAnd, { webhookStatus: 'FAILED', payment: { isNot: null } }],
        },
      }),
      this.prisma.formSubmission.count({
        where: {
          AND: [
            ...baseAnd,
            {
              abandonedWebhookStatus: 'FAILED',
              NOT: { payment: { is: { status: 'COMPLETED' } } },
            },
          ],
        },
      }),
      this.prisma.formSubmission.count({
        where: {
          AND: [...baseAnd, { webhookStatus: 'FAILED', payment: { is: null } }],
        },
      }),
      this.prisma.formSubmission.findMany({
        where: baseWhere,
        distinct: ['formId'],
        select: { formId: true },
      }),
      this.prisma.formSubmission.aggregate({
        where: baseWhere,
        _sum: { webhookAttempts: true, abandonedWebhookAttempts: true },
      }),
    ]);

    return {
      items,
      pagination: {
        page: page ?? 1,
        pageSize: pageSize ?? items.length,
        total: isPaginated ? total : items.length,
        totalPages: pageSize ? Math.max(1, Math.ceil(total / pageSize)) : 1,
      },
      stats: {
        total: allTotal,
        paymentCount,
        abandonedCount,
        leadCount,
        affectedFormsCount: distinctForms.length,
        totalAttempts:
          (attemptAgg._sum.webhookAttempts ?? 0) +
          (attemptAgg._sum.abandonedWebhookAttempts ?? 0),
      },
    };
  }

  private buildSubmissionWhere(
    formId?: string,
    fromDate?: Date,
    toDate?: Date,
    otpFilter?: string,
    utmFilter?: string,
  ): Prisma.FormSubmissionWhereInput {
    const where: Prisma.FormSubmissionWhereInput = {};
    if (formId) where.formId = formId;

    if (fromDate || toDate) {
      where.createdAt = {};
      if (fromDate) where.createdAt.gte = fromDate;
      if (toDate) where.createdAt.lte = toDate;
    }

    if (otpFilter === 'VERIFIED') {
      where.otpStatus = 'VERIFIED';
    } else if (otpFilter === 'UNVERIFIED') {
      where.otpStatus = 'UNVERIFIED';
    }

    if (utmFilter) {
      where.payload = {
        string_contains: utmFilter,
      };
    }

    return where;
  }

  private readonly submissionListInclude = {
    form: {
      select: { title: true, key: true },
    },
    edgeNode: {
      select: { title: true, host: true },
    },
  } satisfies Prisma.FormSubmissionInclude;

  listSubmissions(
    formId?: string,
    fromDate?: Date,
    toDate?: Date,
    otpFilter?: string,
    utmFilter?: string,
    limit?: number,
  ) {
    return this.prisma.formSubmission.findMany({
      where: this.buildSubmissionWhere(
        formId,
        fromDate,
        toDate,
        otpFilter,
        utmFilter,
      ),
      include: this.submissionListInclude,
      orderBy: { createdAt: 'desc' },
      ...(limit !== undefined ? { take: limit } : {}),
    });
  }

  async listSubmissionsPaginated(
    formId: string | undefined,
    fromDate: Date | undefined,
    toDate: Date | undefined,
    otpFilter: string | undefined,
    utmFilter: string | undefined,
    page: number,
    pageSize: number,
  ) {
    const where = this.buildSubmissionWhere(
      formId,
      fromDate,
      toDate,
      otpFilter,
      utmFilter,
    );
    const [total, items] = await this.prisma.$transaction([
      this.prisma.formSubmission.count({ where }),
      this.prisma.formSubmission.findMany({
        where,
        include: this.submissionListInclude,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    };
  }

  private async enqueueFormUpsert(
    form: {
      id: string;
      title: string;
      category?: { name: string } | null;
      key: string;
      slug: string;
      body: unknown;
      webhookUrl?: string | null;
      webhookMethod?: string;
      webhookBodyTemplate?: string | null;
      googleSheetUrl?: string | null;
      googleSheetMeta?: unknown;
      otpEnabled?: boolean;
      otpField?: string | null;
      otpTemplate?: string | null;
      otpLength?: number;
      sendUtmToWebhook?: boolean;
      sendUtmToSheet?: boolean;
      paymentEnabled?: boolean;
      abandonedCartEnabled?: boolean;
      formProducts?: Array<{ productId: string }>;
      updatedAt: Date;
    },
    tx: Prisma.TransactionClient,
  ) {
    const payload = {
      idempotencyKey: `form:upsert:${form.key}:${form.updatedAt.getTime()}`,
      action: 'upsert',
      key: form.key,
      form: {
        id: form.id,
        title: form.title,
        category: form.category?.name || null,
        key: form.key,
        slug: form.slug,
        body: form.body,
        webhookUrl: form.webhookUrl,
        webhookMethod: form.webhookMethod || 'POST',
        webhookBodyTemplate: form.webhookBodyTemplate ?? null,
        googleSheetUrl: form.googleSheetUrl,
        googleSheetMeta: form.googleSheetMeta,
        otpEnabled: form.otpEnabled,
        otpField: form.otpField,
        otpTemplate: form.otpTemplate,
        otpLength: form.otpLength,
        sendUtmToWebhook: form.sendUtmToWebhook,
        sendUtmToSheet: form.sendUtmToSheet,
        paymentEnabled: form.paymentEnabled,
        abandonedCartEnabled: form.abandonedCartEnabled ?? false,
        productIds: form.formProducts?.map((fp) => fp.productId) || [],
      },
    };
    await tx.outboxEvent.create({
      data: {
        eventType: 'form.sync',
        idempotencyKey: payload.idempotencyKey,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
  }
}
