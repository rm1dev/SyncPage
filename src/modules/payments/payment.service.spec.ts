import { PaymentStatus } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PaymentService } from './payment.service';

describe('PaymentService', () => {
  function makeService() {
    const paymentCount = jest.fn();
    const paymentFindMany = jest.fn();
    const paymentGroupBy = jest.fn();
    const formFindMany = jest.fn();
    const transaction = jest.fn((ops: Promise<unknown>[]) => Promise.all(ops));

    const prismaMock = {
      payment: {
        count: paymentCount,
        findMany: paymentFindMany,
        groupBy: paymentGroupBy,
      },
      form: {
        findMany: formFindMany,
      },
      $transaction: transaction,
    };

    const service = new PaymentService(prismaMock as unknown as PrismaService);
    return {
      service,
      paymentCount,
      paymentFindMany,
      paymentGroupBy,
      formFindMany,
      transaction,
    };
  }

  it('builds structured DB filters without clobbering multiple OR clauses', async () => {
    const { service, paymentCount, paymentFindMany, paymentGroupBy } =
      makeService();
    paymentCount.mockResolvedValue(0);
    paymentFindMany.mockResolvedValue([]);
    paymentGroupBy.mockResolvedValue([]);

    const fromDate = new Date(2026, 2, 21, 0, 0, 0, 0);
    const toDate = new Date(2026, 11, 28, 23, 59, 59, 999);

    await service.listPaginated(
      {
        formId: 'form-1',
        productId: 'prod-1',
        edgeNodeId: 'master',
        status: PaymentStatus.COMPLETED,
        fromDate,
        toDate,
        invoiceNumber: '#۱۰۵',
        refId: '۹۹۸۸۷۷',
        cardNumber: '6037-9911 1234',
        minAmount: '100,000',
        maxAmount: '۵۰۰,۰۰۰',
        paymentQuery: 'ناموفق',
      },
      1,
      20,
    );

    expect(paymentFindMany).toHaveBeenCalledTimes(1);
    const callArg = (
      paymentFindMany.mock.calls[0] as Array<Record<string, unknown>>
    )[0];
    const where = callArg.where as { AND: Array<Record<string, unknown>> };
    expect(Array.isArray(where.AND)).toBe(true);
    expect(where.AND).toContainEqual({ formId: 'form-1' });
    expect(where.AND).toContainEqual({ productId: 'prod-1' });
    expect(where.AND).toContainEqual({ edgeNodeId: null });
    expect(where.AND).toContainEqual({ status: PaymentStatus.COMPLETED });
    expect(where.AND).toContainEqual({
      createdAt: { gte: fromDate, lte: toDate },
    });
    expect(where.AND).toContainEqual({ invoiceNumber: 105 });
    expect(where.AND).toContainEqual({
      refId: { contains: '998877', mode: 'insensitive' },
    });
    expect(where.AND).toContainEqual({
      OR: [
        { cardNumber: { contains: '6037-9911 1234', mode: 'insensitive' } },
        { cardNumber: { contains: '603799111234', mode: 'insensitive' } },
      ],
    });
    expect(where.AND).toContainEqual({
      amount: { gte: 100000, lte: 500000 },
    });

    const queryOrClause = where.AND.find(
      (clause) =>
        'OR' in clause &&
        Array.isArray(clause.OR) &&
        clause.OR.some((item: Record<string, unknown>) => 'payCode' in item),
    ) as { OR: Array<Record<string, unknown>> };
    expect(queryOrClause.OR).toContainEqual({ status: PaymentStatus.FAILED });
    expect(queryOrClause.OR).not.toContainEqual({
      status: PaymentStatus.COMPLETED,
    });
  });

  it('supports edge node id and master keyword in paymentQuery', async () => {
    const { service, paymentCount, paymentFindMany, paymentGroupBy } =
      makeService();
    paymentCount.mockResolvedValue(0);
    paymentFindMany.mockResolvedValue([]);
    paymentGroupBy.mockResolvedValue([]);

    await service.listPaginated(
      {
        edgeNodeId: 'node-42',
        paymentQuery: 'مستر',
      },
      1,
      20,
    );

    const callArg = (
      paymentFindMany.mock.calls[0] as Array<Record<string, unknown>>
    )[0];
    const where = callArg.where as { AND: Array<Record<string, unknown>> };
    expect(where.AND).toContainEqual({ edgeNodeId: 'node-42' });
    const queryOrClause = where.AND.find((clause) => 'OR' in clause) as {
      OR: Array<Record<string, unknown>>;
    };
    expect(queryOrClause.OR).toContainEqual({ edgeNodeId: null });
  });

  it('short-circuits invalid filters with empty results and zero stats', async () => {
    const { service, paymentFindMany, paymentCount } = makeService();

    const invalidDateRes = await service.listPaginated(
      { invalidDateFilter: true },
      1,
      20,
    );
    expect(invalidDateRes).toEqual({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
      stats: {
        completedCount: 0,
        pendingCount: 0,
        failedCount: 0,
        totalCompletedAmount: 0,
      },
    });

    expect(
      await service.list({
        fromDate: new Date(2026, 5, 2),
        toDate: new Date(2026, 5, 1),
      }),
    ).toEqual([]);
    expect(await service.list({ invoiceNumber: 'not-a-number' })).toEqual([]);
    expect(await service.list({ minAmount: '500', maxAmount: '100' })).toEqual(
      [],
    );

    expect(paymentFindMany).not.toHaveBeenCalled();
    expect(paymentCount).not.toHaveBeenCalled();
  });

  it('filters by payerName and payerMobile with exact stats, order, and no hidden field leakage', async () => {
    const { service, paymentFindMany, formFindMany } = makeService();

    const candidates = [
      {
        id: 'p-1',
        status: PaymentStatus.COMPLETED,
        amount: 200000,
        formId: 'f-1',
        submission: {
          payload: {
            fullName: 'علی رضایی',
            mobile: '+989121112233',
            address: 'خیابان آزادی',
          },
        },
      },
      {
        id: 'p-2',
        status: PaymentStatus.PENDING,
        amount: 150000,
        formId: 'f-1',
        submission: {
          payload: {
            fullName: 'سارا محمدی',
            mobile: '09359998877',
            address: 'تهران علی‌آباد',
            national_code: '0011223344',
          },
        },
      },
      {
        id: 'p-3',
        status: PaymentStatus.COMPLETED,
        amount: 300000,
        formId: 'f-2',
        submission: {
          payload: {
            custom_name: 'محمدرضا علوی',
            cell_num: '09121112233',
          },
        },
      },
    ];

    formFindMany.mockResolvedValue([
      { id: 'f-1', otpField: 'mobile', body: [] },
      {
        id: 'f-2',
        otpField: 'cell_num',
        body: [
          { name: 'custom_name', label: 'نام و نام خانوادگی', type: 'text' },
          { name: 'cell_num', label: 'شماره موبایل', type: 'tel' },
        ],
      },
    ]);

    const fullRecords = {
      'p-1': { id: 'p-1', status: PaymentStatus.COMPLETED, amount: 200000 },
      'p-3': { id: 'p-3', status: PaymentStatus.COMPLETED, amount: 300000 },
    };

    paymentFindMany
      .mockResolvedValueOnce(candidates)
      .mockResolvedValueOnce([fullRecords['p-1']]);

    const result = await service.listPaginated(
      { payerName: 'علی', payerMobile: '۰۹۱۲۱۱۱۲۲۳۳' },
      1,
      10,
    );

    expect(formFindMany).toHaveBeenCalledTimes(1);
    expect(result.items.map((item) => item.id)).toEqual(['p-1']);
    expect(result.pagination).toEqual({
      page: 1,
      pageSize: 10,
      total: 1,
      totalPages: 1,
    });
    expect(result.stats).toEqual({
      completedCount: 1,
      pendingCount: 0,
      failedCount: 0,
      totalCompletedAmount: 200000,
    });

    // Ensure hidden address/national_code values never match payerName/payerMobile
    paymentFindMany.mockResolvedValueOnce(candidates);
    const byAddress = await service.list({ payerName: 'آزادی' });
    expect(byAddress).toEqual([]);

    paymentFindMany.mockResolvedValueOnce(candidates);
    const byNationalCode = await service.list({ payerMobile: '0011223344' });
    expect(byNationalCode).toEqual([]);

    // Verify list preserves matched order when multiple records match
    paymentFindMany
      .mockResolvedValueOnce(candidates)
      .mockResolvedValueOnce([fullRecords['p-3'], fullRecords['p-1']]);
    const ordered = await service.list({ payerMobile: '09121112233' });
    expect(ordered.map((item) => item.id)).toEqual(['p-1', 'p-3']);
  });

  it('exports Excel containing payer name, mobile, payCode, and settledAt columns', async () => {
    const { service } = makeService();
    const payments = [
      {
        id: 'pay-1',
        invoiceNumber: 105,
        quantity: 2,
        amount: 450000,
        status: PaymentStatus.COMPLETED,
        refId: '777888',
        payCode: 'pp-code-1',
        cardNumber: '603799******1234',
        errorMessage: null,
        createdAt: new Date(2026, 11, 28, 10, 0, 0),
        verifiedAt: new Date(2026, 11, 28, 10, 1, 0),
        settledAt: new Date(2026, 11, 28, 10, 5, 0),
        form: {
          id: 'f-1',
          title: 'فرم خرید',
          key: 'buy',
          slug: 'buy',
          otpField: 'mobile',
          body: [],
        },
        product: {
          id: 'pr-1',
          title: 'دوره طلایی',
          sku: 'GOLD-1',
          price: 225000,
        },
        submission: {
          id: 'sub-1',
          payload: { fullName: 'علی رضایی', mobile: '09123456789' },
          createdAt: new Date(2026, 11, 28, 9, 59, 0),
          otpStatus: 'NOT_REQUIRED',
        },
        edgeNode: null,
      },
    ] as unknown as Awaited<ReturnType<PaymentService['list']>>;

    const buffer = await service.exportExcel(payments);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet('لیست پرداخت‌ها');
    expect(sheet).toBeDefined();

    const headers = (
      sheet!.getRow(1).values as Array<string | undefined>
    ).slice(1);
    expect(headers).toContain('نام پرداخت‌کننده');
    expect(headers).toContain('شماره موبایل');
    expect(headers).toContain('کد درگاه (PayCode)');
    expect(headers).toContain('تاریخ تسویه (جلالی)');

    const rowValues = (sheet!.getRow(2).values as Array<unknown>).slice(1);
    const valueByHeader = new Map<string, unknown>(
      headers.map((header, idx) => [header ?? '', rowValues[idx]]),
    );

    expect(valueByHeader.get('نام پرداخت‌کننده')).toBe('علی رضایی');
    expect(valueByHeader.get('شماره موبایل')).toBe('09123456789');
    expect(valueByHeader.get('کد درگاه (PayCode)')).toBe('pp-code-1');
    expect(String(valueByHeader.get('تاریخ تسویه (جلالی)'))).toContain(
      '1405/10/07',
    );
  });
});
