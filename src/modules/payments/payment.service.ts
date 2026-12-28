import { Injectable } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  createExcelWorkbook,
  formatJalaliDateTime,
} from '../../common/excel.util';
import { normalizeDigits } from '../form-engine/webhook-template';
import {
  extractPayerInfo,
  matchesPayerMobile,
  matchesPayerName,
  normalizePersianText,
  parsePositiveIntFilter,
  PaymentFormMeta,
} from './payment-payer.util';

export interface PaymentFilter {
  formId?: string;
  productId?: string;
  edgeNodeId?: string;
  status?: PaymentStatus;
  fromDate?: Date;
  toDate?: Date;
  invalidDateFilter?: boolean;
  payerName?: string;
  payerMobile?: string;
  paymentQuery?: string;
  invoiceNumber?: string;
  refId?: string;
  cardNumber?: string;
  minAmount?: string;
  maxAmount?: string;
}

@Injectable()
export class PaymentService {
  constructor(private readonly prisma: PrismaService) {}

  private readonly listOrderBy: Prisma.PaymentOrderByWithRelationInput[] = [
    { createdAt: 'desc' },
    { id: 'desc' },
  ];

  private buildWhere(filter: PaymentFilter): {
    where: Prisma.PaymentWhereInput;
    impossible: boolean;
  } {
    if (filter.invalidDateFilter) {
      return { where: {}, impossible: true };
    }
    if (filter.fromDate && filter.toDate && filter.fromDate > filter.toDate) {
      return { where: {}, impossible: true };
    }

    const andClauses: Prisma.PaymentWhereInput[] = [];

    if (filter.formId) andClauses.push({ formId: filter.formId });
    if (filter.productId) andClauses.push({ productId: filter.productId });
    if (filter.edgeNodeId) {
      andClauses.push({
        edgeNodeId: filter.edgeNodeId === 'master' ? null : filter.edgeNodeId,
      });
    }
    if (filter.status) andClauses.push({ status: filter.status });

    if (filter.fromDate || filter.toDate) {
      const createdAt: Prisma.DateTimeFilter = {};
      if (filter.fromDate) createdAt.gte = filter.fromDate;
      if (filter.toDate) createdAt.lte = filter.toDate;
      andClauses.push({ createdAt });
    }

    const invoiceParsed = parsePositiveIntFilter(filter.invoiceNumber, {
      stripHash: true,
    });
    if (invoiceParsed.invalid) {
      return { where: {}, impossible: true };
    }
    if (invoiceParsed.value !== undefined) {
      andClauses.push({ invoiceNumber: invoiceParsed.value });
    }

    const refIdQuery = filter.refId?.trim();
    if (refIdQuery) {
      andClauses.push({
        refId: {
          contains: normalizeDigits(refIdQuery),
          mode: 'insensitive',
        },
      });
    }

    const cardQuery = filter.cardNumber?.trim();
    if (cardQuery) {
      const cardDigits = normalizeDigits(cardQuery);
      const cardCompact = cardDigits.replace(/[\s-]/g, '');
      if (cardCompact && cardCompact !== cardDigits) {
        andClauses.push({
          OR: [
            { cardNumber: { contains: cardDigits, mode: 'insensitive' } },
            { cardNumber: { contains: cardCompact, mode: 'insensitive' } },
          ],
        });
      } else {
        andClauses.push({
          cardNumber: { contains: cardDigits, mode: 'insensitive' },
        });
      }
    }

    const minAmountParsed = parsePositiveIntFilter(filter.minAmount, {
      stripCommas: true,
      allowZero: true,
    });
    const maxAmountParsed = parsePositiveIntFilter(filter.maxAmount, {
      stripCommas: true,
      allowZero: true,
    });
    if (minAmountParsed.invalid || maxAmountParsed.invalid) {
      return { where: {}, impossible: true };
    }
    if (
      minAmountParsed.value !== undefined &&
      maxAmountParsed.value !== undefined &&
      minAmountParsed.value > maxAmountParsed.value
    ) {
      return { where: {}, impossible: true };
    }
    if (
      minAmountParsed.value !== undefined ||
      maxAmountParsed.value !== undefined
    ) {
      const amountFilter: Prisma.IntFilter = {};
      if (minAmountParsed.value !== undefined) {
        amountFilter.gte = minAmountParsed.value;
      }
      if (maxAmountParsed.value !== undefined) {
        amountFilter.lte = maxAmountParsed.value;
      }
      andClauses.push({ amount: amountFilter });
    }

    const paymentQuery = filter.paymentQuery?.trim();
    if (paymentQuery) {
      const qDigits = normalizeDigits(paymentQuery);
      const qCompact = qDigits.replace(/[\s-]/g, '');
      const qNorm = normalizePersianText(paymentQuery);
      const orConditions: Prisma.PaymentWhereInput[] = [
        { id: { contains: paymentQuery, mode: 'insensitive' } },
        { refId: { contains: qDigits, mode: 'insensitive' } },
        { cardNumber: { contains: qDigits, mode: 'insensitive' } },
        { payCode: { contains: paymentQuery, mode: 'insensitive' } },
        { clientRefId: { contains: paymentQuery, mode: 'insensitive' } },
        { errorMessage: { contains: paymentQuery, mode: 'insensitive' } },
        {
          product: {
            is: { title: { contains: paymentQuery, mode: 'insensitive' } },
          },
        },
        {
          product: {
            is: { sku: { contains: qDigits, mode: 'insensitive' } },
          },
        },
        {
          form: {
            is: { title: { contains: paymentQuery, mode: 'insensitive' } },
          },
        },
        {
          form: {
            is: { key: { contains: paymentQuery, mode: 'insensitive' } },
          },
        },
        {
          edgeNode: {
            is: { title: { contains: paymentQuery, mode: 'insensitive' } },
          },
        },
      ];

      if (qCompact && qCompact !== qDigits) {
        orConditions.push({
          cardNumber: { contains: qCompact, mode: 'insensitive' },
        });
      }

      const qInvoice = parsePositiveIntFilter(paymentQuery, {
        stripHash: true,
      });
      if (qInvoice.value !== undefined) {
        orConditions.push({ invoiceNumber: qInvoice.value });
      }

      const qAmount = parsePositiveIntFilter(paymentQuery, {
        stripCommas: true,
        allowZero: true,
      });
      if (qAmount.value !== undefined) {
        orConditions.push({ amount: qAmount.value });
      }

      if (qNorm.includes('master') || qNorm.includes('مستر')) {
        orConditions.push({ edgeNodeId: null });
      }

      const matchedStatuses = new Set<PaymentStatus>();
      if (
        qNorm.includes('ناموفق') ||
        qNorm.includes('failed') ||
        qNorm === 'fail'
      ) {
        matchedStatuses.add(PaymentStatus.FAILED);
      } else if (
        qNorm.includes('موفق') ||
        qNorm.includes('completed') ||
        qNorm.includes('complete')
      ) {
        matchedStatuses.add(PaymentStatus.COMPLETED);
      }
      if (
        qNorm.includes('در انتظار') ||
        qNorm.includes('انتظار') ||
        qNorm.includes('pending')
      ) {
        matchedStatuses.add(PaymentStatus.PENDING);
      }
      if (
        qNorm.includes('ریورس') ||
        qNorm.includes('برگشت خورده') ||
        qNorm.includes('reversed') ||
        qNorm.includes('reverse')
      ) {
        matchedStatuses.add(PaymentStatus.REVERSED);
      }
      for (const status of matchedStatuses) {
        orConditions.push({ status });
      }

      andClauses.push({ OR: orConditions });
    }

    return {
      where: andClauses.length > 0 ? { AND: andClauses } : {},
      impossible: false,
    };
  }

  private readonly listInclude = {
    form: {
      select: {
        id: true,
        title: true,
        key: true,
        slug: true,
        otpField: true,
        body: true,
      },
    },
    product: { select: { id: true, title: true, sku: true, price: true } },
    submission: {
      select: {
        id: true,
        payload: true,
        createdAt: true,
        otpStatus: true,
      },
    },
    edgeNode: { select: { id: true, title: true } },
  } satisfies Prisma.PaymentInclude;

  private async filterCandidatesByPayer(
    where: Prisma.PaymentWhereInput,
    payerName?: string,
    payerMobile?: string,
  ) {
    const candidates = await this.prisma.payment.findMany({
      where,
      orderBy: this.listOrderBy,
      select: {
        id: true,
        status: true,
        amount: true,
        formId: true,
        submission: {
          select: {
            payload: true,
          },
        },
      },
    });

    if (candidates.length === 0) return [];

    const formIds = [...new Set(candidates.map((c) => c.formId))];
    const forms = await this.prisma.form.findMany({
      where: { id: { in: formIds } },
      select: {
        id: true,
        otpField: true,
        body: true,
      },
    });
    const formMap = new Map<string, PaymentFormMeta>(
      forms.map((form) => [
        form.id,
        { otpField: form.otpField, body: form.body },
      ]),
    );

    const nameQuery = payerName ?? '';
    const mobileQuery = payerMobile ?? '';
    return candidates.filter((candidate) => {
      const payer = extractPayerInfo(
        formMap.get(candidate.formId),
        candidate.submission?.payload,
      );
      return (
        matchesPayerName(payer.name, nameQuery) &&
        matchesPayerMobile(payer, mobileQuery)
      );
    });
  }

  async list(filter: PaymentFilter = {}) {
    const { where, impossible } = this.buildWhere(filter);
    if (impossible) return [];

    const hasPayerFilter = Boolean(
      filter.payerName?.trim() || filter.payerMobile?.trim(),
    );
    if (!hasPayerFilter) {
      return this.prisma.payment.findMany({
        where,
        orderBy: this.listOrderBy,
        include: this.listInclude,
      });
    }

    const matched = await this.filterCandidatesByPayer(
      where,
      filter.payerName,
      filter.payerMobile,
    );
    if (matched.length === 0) return [];

    const matchedIds = matched.map((item) => item.id);
    const hydrated = await this.prisma.payment.findMany({
      where: { id: { in: matchedIds } },
      include: this.listInclude,
    });
    const byId = new Map(hydrated.map((item) => [item.id, item]));
    return matchedIds
      .map((id) => byId.get(id))
      .filter((item): item is (typeof hydrated)[number] => Boolean(item));
  }

  async listPaginated(filter: PaymentFilter, page: number, pageSize: number) {
    const { where, impossible } = this.buildWhere(filter);
    if (impossible) {
      return {
        items: [],
        pagination: {
          page,
          pageSize,
          total: 0,
          totalPages: 1,
        },
        stats: {
          completedCount: 0,
          pendingCount: 0,
          failedCount: 0,
          totalCompletedAmount: 0,
        },
      };
    }

    const hasPayerFilter = Boolean(
      filter.payerName?.trim() || filter.payerMobile?.trim(),
    );
    if (hasPayerFilter) {
      const matched = await this.filterCandidatesByPayer(
        where,
        filter.payerName,
        filter.payerMobile,
      );

      let completedCount = 0;
      let pendingCount = 0;
      let failedCount = 0;
      let totalCompletedAmount = 0;
      for (const item of matched) {
        if (item.status === PaymentStatus.COMPLETED) {
          completedCount += 1;
          totalCompletedAmount += item.amount;
        } else if (item.status === PaymentStatus.PENDING) {
          pendingCount += 1;
        } else {
          failedCount += 1;
        }
      }

      const total = matched.length;
      const start = (page - 1) * pageSize;
      const pageIds = matched.slice(start, start + pageSize).map((i) => i.id);
      let items: Awaited<ReturnType<PaymentService['list']>> = [];

      if (pageIds.length > 0) {
        const hydrated = await this.prisma.payment.findMany({
          where: { id: { in: pageIds } },
          include: this.listInclude,
        });
        const byId = new Map(hydrated.map((item) => [item.id, item]));
        items = pageIds
          .map((id) => byId.get(id))
          .filter((item): item is (typeof hydrated)[number] => Boolean(item));
      }

      return {
        items,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        stats: {
          completedCount,
          pendingCount,
          failedCount,
          totalCompletedAmount,
        },
      };
    }

    const [total, items, statusSummaries] = await this.prisma.$transaction([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where,
        orderBy: this.listOrderBy,
        include: this.listInclude,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.payment.groupBy({
        by: ['status'],
        where,
        orderBy: { status: 'asc' },
        _count: { id: true },
        _sum: { amount: true },
      }),
    ]);
    const summaryByStatus = new Map<
      PaymentStatus,
      { count: number; totalAmount: number }
    >(
      statusSummaries.map((summary) => {
        const aggregate = summary as {
          status: PaymentStatus;
          _count: { id: number | null };
          _sum: { amount: number | null };
        };
        return [
          aggregate.status,
          {
            count: aggregate._count.id || 0,
            totalAmount: aggregate._sum.amount || 0,
          },
        ];
      }),
    );

    return {
      items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      stats: {
        completedCount:
          summaryByStatus.get(PaymentStatus.COMPLETED)?.count || 0,
        pendingCount: summaryByStatus.get(PaymentStatus.PENDING)?.count || 0,
        failedCount:
          (summaryByStatus.get(PaymentStatus.FAILED)?.count || 0) +
          (summaryByStatus.get(PaymentStatus.REVERSED)?.count || 0),
        totalCompletedAmount:
          summaryByStatus.get(PaymentStatus.COMPLETED)?.totalAmount || 0,
      },
    };
  }

  async getById(id: string) {
    return this.prisma.payment.findUnique({
      where: { id },
      include: {
        form: true,
        product: true,
        submission: true,
        edgeNode: true,
      },
    });
  }

  async getBySubmissionId(submissionId: string) {
    return this.prisma.payment.findUnique({
      where: { submissionId },
      include: {
        form: true,
        product: true,
        submission: true,
      },
    });
  }

  async getByClientRefId(clientRefId: string) {
    return this.prisma.payment.findFirst({
      where: { clientRefId },
      include: {
        form: true,
        product: true,
        submission: true,
      },
    });
  }

  async createPayment(data: {
    submissionId: string;
    formId: string;
    productId: string;
    edgeNodeId?: string | null;
    amount: number;
    payCode?: string | null;
    clientRefId?: string | null;
  }) {
    return this.prisma.payment.create({
      data: {
        submissionId: data.submissionId,
        formId: data.formId,
        productId: data.productId,
        edgeNodeId: data.edgeNodeId || null,
        amount: data.amount,
        payCode: data.payCode || null,
        clientRefId: data.clientRefId || null,
        status: PaymentStatus.PENDING,
      },
      include: {
        product: true,
        form: true,
      },
    });
  }

  async updatePayment(
    id: string,
    data: {
      status?: PaymentStatus;
      refId?: string | null;
      payCode?: string | null;
      cardNumber?: string | null;
      cardHashPan?: string | null;
      errorMessage?: string | null;
      verifiedAt?: Date | null;
    },
  ) {
    return this.prisma.payment.update({
      where: { id },
      data,
      include: {
        product: true,
        form: true,
        submission: true,
      },
    });
  }

  async exportExcel(payments: Awaited<ReturnType<PaymentService['list']>>) {
    const columns = [
      { header: 'شماره فاکتور', key: 'invoiceNumber', width: 14 },
      { header: 'شناسه پرداخت', key: 'id', width: 36 },
      { header: 'نام پرداخت‌کننده', key: 'payerName', width: 22 },
      { header: 'شماره موبایل', key: 'payerMobile', width: 18 },
      { header: 'عنوان فرم', key: 'formTitle', width: 22 },
      { header: 'نام محصول', key: 'productTitle', width: 22 },
      { header: 'کد محصول (SKU)', key: 'productSku', width: 16 },
      { header: 'تعداد', key: 'quantity', width: 10 },
      { header: 'مبلغ (تومان)', key: 'amount', width: 16 },
      { header: 'وضعیت پرداخت', key: 'status', width: 16 },
      { header: 'کد پیگیری (RefID)', key: 'refId', width: 20 },
      { header: 'کد درگاه (PayCode)', key: 'payCode', width: 24 },
      { header: 'شماره کارت', key: 'cardNumber', width: 20 },
      { header: 'نود ثبت‌کننده', key: 'nodeTitle', width: 20 },
      { header: 'تاریخ ثبت (جلالی)', key: 'createdAt', width: 22 },
      { header: 'تاریخ تایید (جلالی)', key: 'verifiedAt', width: 22 },
      { header: 'تاریخ تسویه (جلالی)', key: 'settledAt', width: 22 },
      { header: 'خطای احتمالی', key: 'errorMessage', width: 30 },
    ];

    const statusMap: Record<PaymentStatus, string> = {
      PENDING: 'در انتظار پرداخت',
      COMPLETED: 'موفق',
      FAILED: 'ناموفق',
      REVERSED: 'برگشت خورده (Reverse)',
    };

    const rows = payments.map((p) => {
      const payer = extractPayerInfo(p.form, p.submission?.payload);
      return {
        invoiceNumber: p.invoiceNumber,
        id: p.id,
        payerName: payer.name || '—',
        payerMobile: payer.mobile || '—',
        formTitle: p.form?.title || '—',
        productTitle: p.product?.title || '—',
        productSku: p.product?.sku || '—',
        quantity: p.quantity,
        amount: p.amount.toLocaleString('fa-IR'),
        status: statusMap[p.status] || p.status,
        refId: p.refId || '—',
        payCode: p.payCode || '—',
        cardNumber: p.cardNumber || '—',
        nodeTitle: p.edgeNode?.title || 'سرور Master',
        createdAt: formatJalaliDateTime(p.createdAt),
        verifiedAt: p.verifiedAt ? formatJalaliDateTime(p.verifiedAt) : '—',
        settledAt: p.settledAt ? formatJalaliDateTime(p.settledAt) : '—',
        errorMessage: p.errorMessage || '—',
      };
    });

    return createExcelWorkbook('لیست پرداخت‌ها', columns, rows);
  }
}
