import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { OutboxService } from '../sync/outbox.service';
import { Prisma } from '@prisma/client';
import { IntegrationProfileDto } from './dto/integration-profile.dto';
import {
  isJsonContentType,
  webhookBodyTemplate,
  webhookHeaders,
  webhookMethod,
} from './webhook-config';
import { validateJsonBodyTemplate } from './webhook-template';

@Injectable()
export class IntegrationProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  async list() {
    return this.prisma.integrationProfile.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { forms: true, abandonedCartForms: true } },
      },
    });
  }

  async getById(id: string) {
    const profile = await this.prisma.integrationProfile.findUnique({
      where: { id },
      include: {
        _count: { select: { forms: true, abandonedCartForms: true } },
      },
    });
    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  private validateTemplateConfig(
    method: string,
    headers: Record<string, string>,
    bodyTemplate: string | null,
  ) {
    if (bodyTemplate && method !== 'GET' && isJsonContentType(headers)) {
      validateJsonBodyTemplate(bodyTemplate);
    }
  }

  async create(dto: IntegrationProfileDto) {
    const method = webhookMethod(dto.webhookMethod ?? 'POST');
    const headers = webhookHeaders(dto.webhookHeaders ?? {});
    const bodyTemplate = webhookBodyTemplate(dto.webhookBodyTemplate);
    this.validateTemplateConfig(method, headers, bodyTemplate);

    return this.prisma.integrationProfile.create({
      data: {
        name: dto.name,
        webhookUrl: dto.webhookUrl || null,
        webhookMethod: method,
        webhookHeaders: headers,
        webhookBodyTemplate: bodyTemplate,
        googleSheetUrl: dto.googleSheetUrl || null,
        googleSheetMeta: dto.googleSheetMeta
          ? (dto.googleSheetMeta as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      },
    });
  }

  async update(id: string, dto: IntegrationProfileDto) {
    const existing = await this.getById(id);

    const method =
      dto.webhookMethod === undefined
        ? webhookMethod(existing.webhookMethod)
        : webhookMethod(dto.webhookMethod);
    const headers =
      dto.webhookHeaders === undefined
        ? webhookHeaders(existing.webhookHeaders ?? {})
        : webhookHeaders(dto.webhookHeaders);
    const bodyTemplate =
      dto.webhookBodyTemplate === undefined
        ? existing.webhookBodyTemplate
        : webhookBodyTemplate(dto.webhookBodyTemplate);

    this.validateTemplateConfig(method, headers, bodyTemplate);

    const updatedProfile = await this.prisma.integrationProfile.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.webhookUrl !== undefined
          ? { webhookUrl: dto.webhookUrl || null }
          : {}),
        ...(dto.webhookMethod !== undefined ? { webhookMethod: method } : {}),
        ...(dto.webhookHeaders !== undefined
          ? { webhookHeaders: headers }
          : {}),
        ...(dto.webhookBodyTemplate !== undefined
          ? { webhookBodyTemplate: bodyTemplate }
          : {}),
        ...(dto.googleSheetUrl !== undefined
          ? { googleSheetUrl: dto.googleSheetUrl || null }
          : {}),
        ...(dto.googleSheetMeta !== undefined
          ? {
              googleSheetMeta: dto.googleSheetMeta
                ? (dto.googleSheetMeta as Prisma.InputJsonValue)
                : Prisma.JsonNull,
            }
          : {}),
      },
    });

    // قانون ویرایش: تمام فرم‌هایی که از این پروفایل استفاده کرده‌اند باید مقادیرشان آپدیت شود
    // و یک رکورد سینک برای آپدیت Edgeها ساخته شود
    const [linkedMainForms, linkedAbandonedForms] = await Promise.all([
      this.prisma.form.findMany({
        where: { profileId: id },
        select: { id: true },
      }),
      this.prisma.form.findMany({
        where: { abandonedProfileId: id },
        select: { id: true },
      }),
    ]);

    if (linkedMainForms.length > 0) {
      await this.prisma.form.updateMany({
        where: { profileId: id },
        data: {
          webhookUrl: updatedProfile.webhookUrl,
          webhookMethod: updatedProfile.webhookMethod,
          webhookHeaders:
            (updatedProfile.webhookHeaders as Prisma.InputJsonValue) ??
            Prisma.JsonNull,
          webhookBodyTemplate: updatedProfile.webhookBodyTemplate,
          googleSheetUrl: updatedProfile.googleSheetUrl,
          googleSheetMeta: updatedProfile.googleSheetMeta ?? Prisma.JsonNull,
        },
      });
    }

    if (linkedAbandonedForms.length > 0) {
      await this.prisma.form.updateMany({
        where: { abandonedProfileId: id },
        data: {
          abandonedWebhookUrl: updatedProfile.webhookUrl,
          abandonedWebhookMethod: updatedProfile.webhookMethod,
          abandonedWebhookHeaders:
            (updatedProfile.webhookHeaders as Prisma.InputJsonValue) ??
            Prisma.JsonNull,
          abandonedWebhookBodyTemplate: updatedProfile.webhookBodyTemplate,
        },
      });
    }

    if (linkedMainForms.length > 0 || linkedAbandonedForms.length > 0) {
      // بازیابی مجدد فرم‌های آپدیت شده برای ارسال به Outbox
      const updatedForms = await this.prisma.form.findMany({
        where: { OR: [{ profileId: id }, { abandonedProfileId: id }] },
        include: { category: true, formProducts: true },
      });
      for (const form of updatedForms) {
        await this.outbox.enqueueFormSync({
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
            webhookMethod: form.webhookMethod,
            webhookBodyTemplate: form.webhookBodyTemplate,
            googleSheetUrl: form.googleSheetUrl,
            googleSheetMeta: form.googleSheetMeta,
            otpEnabled: form.otpEnabled,
            otpField: form.otpField,
            otpTemplate: form.otpTemplate,
            otpLength: form.otpLength,
            sendUtmToWebhook: form.sendUtmToWebhook,
            sendUtmToSheet: form.sendUtmToSheet,
            paymentEnabled: form.paymentEnabled,
            abandonedCartEnabled: form.abandonedCartEnabled,
            productIds: form.formProducts?.map((fp) => fp.productId) || [],
          },
        });
      }
    }

    return updatedProfile;
  }

  async remove(id: string) {
    const profile = await this.getById(id);

    if (profile._count.forms > 0 || profile._count.abandonedCartForms > 0) {
      throw new BadRequestException(
        'این پروفایل در حال استفاده است و قابل حذف نیست. ابتدا آن را از فرم‌ها بردارید.',
      );
    }

    await this.prisma.integrationProfile.delete({ where: { id } });
    return { deleted: true };
  }
}
