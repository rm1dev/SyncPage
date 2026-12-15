import {
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, join } from 'path';
import { PrismaService } from '../../common/prisma/prisma.service';
import { formatJalaliDateTime } from '../../common/excel.util';
import { PaymentSettlementService } from './payment-settlement.service';

@Controller()
export class PaymentVerifyController {
  private readonly logger = new Logger(PaymentVerifyController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settlement: PaymentSettlementService,
    private readonly config: ConfigService,
  ) {}

  @Get([':slug/verify', ':slug/verify/'])
  async handleVerifyGet(
    @Param('slug') slug: string,
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.processVerify(slug, query, {}, res);
  }

  @Post([':slug/verify', ':slug/verify/'])
  async handleVerifyPost(
    @Param('slug') slug: string,
    @Query() query: Record<string, string>,
    @Body() body: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.processVerify(slug, query, body, res);
  }

  private async processVerify(
    slug: string,
    query: Record<string, string>,
    body: Record<string, string>,
    res: Response,
  ) {
    // PayPing posts a form-urlencoded envelope with the payment identifiers in data.
    const callbackData = this.parseCallbackData(body.data ?? query.data);
    const envelope = this.parseCallbackData(body);
    const field = (key: string): string => {
      const value = callbackData[key] ?? envelope[key] ?? query[key];
      return typeof value === 'string' || typeof value === 'number'
        ? String(value).trim()
        : '';
    };
    const refId = field('paymentRefId') || field('refId') || field('RefId');
    const paymentCode = field('paymentCode');
    const clientRefId = field('clientRefId') || field('ClientRefId');
    const statusValue = envelope.status ?? query.status;
    const status =
      typeof statusValue === 'string' || typeof statusValue === 'number'
        ? String(statusValue).trim()
        : '';
    const callbackAmount = field('amount');

    this.logger.log(
      `PayPing return for slug="${slug}", paymentRefId="${refId}", clientRefId="${clientRefId}"`,
    );

    const form = await this.prisma.form.findUnique({ where: { slug } });
    // Never associate an unrecognized callback with another customer's pending order.
    const payment =
      form && clientRefId
        ? await this.prisma.payment.findFirst({
            where: { id: clientRefId, formId: form.id },
            include: { product: true },
          })
        : null;

    let result = payment;
    let callbackError = '';
    if (!payment) {
      callbackError = 'اطلاعات تراکنش یافت نشد یا معتبر نیست';
    } else if (payment.status === 'COMPLETED') {
      if (
        (refId && payment.refId !== refId) ||
        (paymentCode && payment.payCode !== paymentCode)
      ) {
        callbackError = 'کد رهگیری با تراکنش تاییدشده مطابقت ندارد';
      }
    } else if (payment.status !== 'REVERSED') {
      if (!paymentCode || payment.payCode !== paymentCode) {
        callbackError = 'کد پرداخت بازگشتی با سفارش ثبت‌شده مطابقت ندارد';
      } else if (status !== '1' && status !== '0') {
        callbackError = 'وضعیت بازگشتی پرداخت معتبر نیست';
      } else if (
        status === '1' &&
        (!/^\d+$/.test(refId) || !Number.isSafeInteger(Number(refId)))
      ) {
        callbackError = 'کد رهگیری بازگشتی پرداخت معتبر نیست';
      } else if (
        (status === '1' || callbackAmount) &&
        (!/^\d+$/.test(callbackAmount) ||
          Number(callbackAmount) !== payment.amount)
      ) {
        callbackError = 'مبلغ بازگشتی با مبلغ سفارش مطابقت ندارد';
      } else {
        const updated = await this.settlement.receiveCallback(
          payment.id,
          paymentCode,
          status === '1' ? refId : null,
        );
        result = { ...updated, product: payment.product };
      }
    }

    const htmlContent = this.renderVerifyPage(slug, {
      isSuccess: !callbackError && result?.status === 'COMPLETED',
      isReversed: !callbackError && result?.status === 'REVERSED',
      isPending: !callbackError && result?.status === 'PENDING',
      productTitle: result?.product?.title || 'محصول',
      quantity: result?.quantity ?? 1,
      invoiceNumber: result?.invoiceNumber ?? null,
      amount: result?.amount ?? 0,
      refId: result?.refId || '',
      cardNumber: result?.cardNumber || '',
      errorMessage: callbackError || result?.errorMessage || '',
      date: result?.verifiedAt ?? result?.settledAt ?? new Date(),
    });

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(htmlContent);
  }

  private parseCallbackData(value: unknown): Record<string, unknown> {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        return {};
      }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return {};
  }

  private renderVerifyPage(
    slug: string,
    data: {
      isSuccess: boolean;
      isReversed: boolean;
      isPending: boolean;
      productTitle: string;
      quantity: number;
      invoiceNumber: number | null;
      amount: number;
      refId: string;
      cardNumber: string;
      errorMessage: string;
      date: Date;
    },
  ): string {
    const staticPath =
      this.config.get<string>('staticPagesPath') || './static_pages';
    const absStaticPath = isAbsolute(staticPath)
      ? staticPath
      : join(process.cwd(), staticPath);
    const verifyHtmlPath = join(absStaticPath, slug, 'verify.html');

    const cardHtml = this.generateResultCardHtml(slug, data);

    if (existsSync(verifyHtmlPath)) {
      try {
        const rawHtml = readFileSync(verifyHtmlPath, 'utf8');
        // جستجوی المنت با شناسه content-section
        const contentSectionRegex =
          /(<([a-zA-Z0-9]+)[^>]*\bid=["']content-section["'][^>]*>)([\s\S]*?)(<\/\2>)/i;

        if (contentSectionRegex.test(rawHtml)) {
          return rawHtml.replace(contentSectionRegex, `$1\n${cardHtml}\n$4`);
        }

        // در صورت عدم وجود تگ دقیق، قبل از پایان body درج می‌کنیم
        if (rawHtml.includes('</body>')) {
          return rawHtml.replace('</body>', `${cardHtml}\n</body>`);
        }

        return `${rawHtml}\n${cardHtml}`;
      } catch (err) {
        this.logger.error(`Error reading ${verifyHtmlPath}:`, err);
      }
    }

    // تمپلیت پیش‌فرض کامل در صورتی که verify.html در پکیج لندینگ وجود نداشت
    return this.generateFullFallbackHtml(slug, cardHtml);
  }

  private generateResultCardHtml(
    slug: string,
    data: {
      isSuccess: boolean;
      isReversed: boolean;
      isPending: boolean;
      productTitle: string;
      quantity: number;
      invoiceNumber: number | null;
      amount: number;
      refId: string;
      cardNumber: string;
      errorMessage: string;
      date: Date;
    },
  ): string {
    const jalaliDateStr = formatJalaliDateTime(data.date);

    if (data.isPending) {
      return `
<div class="sp-payment-result sp-payment-pending" style="font-family: inherit; direction: rtl; text-align: right; background: #fffbeb; border: 1px solid #f59e0b; border-radius: 12px; padding: 2rem; max-width: 580px; margin: 2rem auto; box-shadow: 0 10px 25px -5px rgba(245, 158, 11, 0.1);">
  <div style="text-align: center; margin-bottom: 1.5rem;">
    <div style="width: 64px; height: 64px; background: #f59e0b; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 1rem;">
      <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.5"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
    </div>
    <h2 style="color: #92400e; margin: 0 0 0.5rem 0; font-size: 1.5rem; font-weight: 700;">پرداخت در حال بررسی است</h2>
    <p style="color: #b45309; margin: 0; font-size: 0.95rem; line-height: 1.5;">نتیجهٔ نهایی تراکنش هنوز مشخص نشده است.</p>
  </div>

  ${
    data.refId
      ? `
  <div style="background: #ffffff; border-radius: 8px; border: 1px solid #fde68a; padding: 1.25rem; margin-bottom: 1.5rem;">
    <div style="display: flex; justify-content: space-between; padding: 0.4rem 0;">
      <span style="color: #6b7280; font-size: 0.9rem;">کد رهگیری:</span>
      <code style="color: #1f2937; font-weight: 700; font-family: monospace;">${this.escape(data.refId)}</code>
    </div>
  </div>`
      : ''
  }

  <div style="text-align: center;">
    <a href="/${encodeURIComponent(slug)}/" style="display: inline-block; background: #f59e0b; color: #ffffff; text-decoration: none; padding: 0.75rem 2rem; border-radius: 8px; font-weight: 600; font-size: 0.95rem;">
      بازگشت به صفحه اصلی
    </a>
  </div>
</div>`;
    }

    if (data.isSuccess) {
      return `
<div class="sp-payment-result sp-payment-success" style="font-family: inherit; direction: rtl; text-align: right; background: #ecfdf5; border: 1px solid #10b981; border-radius: 12px; padding: 2rem; max-width: 580px; margin: 2rem auto; box-shadow: 0 10px 25px -5px rgba(16, 185, 129, 0.1);">
  <div style="text-align: center; margin-bottom: 1.5rem;">
    <div style="width: 64px; height: 64px; background: #10b981; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 1rem;">
      <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
    </div>
    <h2 style="color: #065f46; margin: 0 0 0.5rem 0; font-size: 1.5rem; font-weight: 700;">پرداخت با موفقیت انجام شد</h2>
    <p style="color: #047857; margin: 0; font-size: 0.95rem;">سفارش شما با موفقیت ثبت و تایید گردید.</p>
  </div>
  
  <div style="background: #ffffff; border-radius: 8px; border: 1px solid #d1fae5; padding: 1.25rem; margin-bottom: 1.5rem;">
    ${
      data.invoiceNumber != null
        ? `
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0; border-bottom: 1px dashed #e5e7eb;">
      <span style="color: #6b7280; font-size: 0.9rem;">شماره سفارش / فاکتور:</span>
      <strong style="color: #111827; font-family: monospace;">#${data.invoiceNumber}</strong>
    </div>`
        : ''
    }
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0; border-bottom: 1px dashed #e5e7eb;">
      <span style="color: #6b7280; font-size: 0.9rem;">محصول سفارش داده شده:</span>
      <strong style="color: #111827; font-size: 0.95rem;">${this.escape(data.productTitle)}${data.quantity > 1 ? ` <span style="color: #059669;">(× ${data.quantity.toLocaleString('fa-IR')} عدد)</span>` : ''}</strong>
    </div>
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0; border-bottom: 1px dashed #e5e7eb;">
      <span style="color: #6b7280; font-size: 0.9rem;">مبلغ پرداخت شده:</span>
      <strong style="color: #059669; font-size: 1.15rem;">${data.amount.toLocaleString('fa-IR')} تومان</strong>
    </div>
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0; border-bottom: 1px dashed #e5e7eb;">
      <span style="color: #6b7280; font-size: 0.9rem;">شماره پیگیری درگاه (RefID):</span>
      <code style="color: #1f2937; font-weight: 700; font-family: monospace; font-size: 1.05rem;">${this.escape(data.refId)}</code>
    </div>
    ${
      data.cardNumber
        ? `
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0; border-bottom: 1px dashed #e5e7eb;">
      <span style="color: #6b7280; font-size: 0.9rem;">شماره کارت پرداخت‌کننده:</span>
      <span style="color: #374151; direction: ltr; font-family: monospace; font-weight: 600;">${this.escape(data.cardNumber)}</span>
    </div>`
        : ''
    }
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0;">
      <span style="color: #6b7280; font-size: 0.9rem;">تاریخ و زمان پرداخت:</span>
      <span style="color: #374151; font-size: 0.9rem;">${jalaliDateStr}</span>
    </div>
  </div>

  <div style="text-align: center;">
    <a href="/${encodeURIComponent(slug)}/" style="display: inline-block; background: #10b981; color: #ffffff; text-decoration: none; padding: 0.75rem 2rem; border-radius: 8px; font-weight: 600; font-size: 0.95rem; transition: background 0.2s;">
      بازگشت به صفحه اصلی
    </a>
  </div>
</div>
`;
    }

    return `
<div class="sp-payment-result sp-payment-failed" style="font-family: inherit; direction: rtl; text-align: right; background: #fef2f2; border: 1px solid #ef4444; border-radius: 12px; padding: 2rem; max-width: 580px; margin: 2rem auto; box-shadow: 0 10px 25px -5px rgba(239, 68, 68, 0.1);">
  <div style="text-align: center; margin-bottom: 1.5rem;">
    <div style="width: 64px; height: 64px; background: #ef4444; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 1rem;">
      <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </div>
    <h2 style="color: #991b1b; margin: 0 0 0.5rem 0; font-size: 1.5rem; font-weight: 700;">پرداخت ناموفق بود</h2>
    <p style="color: #b91c1c; margin: 0; font-size: 0.95rem; line-height: 1.5;">${this.escape(data.errorMessage || 'تراکنش انجام نشد یا توسط کاربر لغو گردید.')}</p>
  </div>
  
  <div style="background: #ffffff; border-radius: 8px; border: 1px solid #fee2e2; padding: 1.25rem; margin-bottom: 1.5rem;">
    ${
      data.refId
        ? `
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0; border-bottom: 1px dashed #e5e7eb;">
      <span style="color: #6b7280; font-size: 0.9rem;">کد پیگیری درگاه:</span>
      <code style="color: #1f2937; font-weight: 700; font-family: monospace;">${this.escape(data.refId)}</code>
    </div>`
        : ''
    }
    <div style="display: flex; justify-content: space-between; padding: 0.6rem 0;">
      <span style="color: #6b7280; font-size: 0.9rem;">وضعیت:</span>
      <span style="color: #dc2626; font-weight: 700;">${data.isReversed ? 'مغایرت مبلغ - برگشت داده شده (Reverse)' : 'ناموفق'}</span>
    </div>
  </div>

  <div style="text-align: center;">
    <a href="/${encodeURIComponent(slug)}/" style="display: inline-block; background: #ef4444; color: #ffffff; text-decoration: none; padding: 0.75rem 2rem; border-radius: 8px; font-weight: 600; font-size: 0.95rem;">
      بازگشت و تلاش مجدد
    </a>
  </div>
</div>
`;
  }

  private generateFullFallbackHtml(slug: string, cardHtml: string): string {
    return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>وضعیت پرداخت</title>
  <style>
    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      background-color: #f3f4f6;
      color: #1f2937;
      margin: 0;
      padding: 2rem 1rem;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      box-sizing: border-box;
    }
    #content-section {
      width: 100%;
    }
  </style>
</head>
<body>
  <div id="content-section">
    ${cardHtml}
  </div>
</body>
</html>`;
  }

  private escape(str: string): string {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}
