import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { FormEngineService } from './form-engine.service';

describe('FormEngineService.createOrder', () => {
  const originalRole = process.env.NODE_ROLE;

  afterEach(() => {
    if (originalRole === undefined) delete process.env.NODE_ROLE;
    else process.env.NODE_ROLE = originalRole;
  });

  const makeService = (overrides?: {
    form?: Record<string, unknown>;
    existingDraft?: Record<string, unknown> | null;
  }) => {
    const form = {
      id: 'form-1',
      key: 'sale',
      slug: 'sale',
      title: 'فرم فروش',
      paymentEnabled: true,
      otpEnabled: false,
      otpField: 'mobile',
      body: [
        { name: 'fullName', type: 'text', required: true },
        {
          name: 'mobile',
          type: 'tel',
          required: true,
          pattern: '^09[0-9]{9}$',
        },
      ],
      formProducts: [{ productId: 'prod-1' }],
      ...overrides?.form,
    };

    const createdSubmissions: Array<Record<string, unknown>> = [];
    const createdPayments: Array<Record<string, unknown>> = [];
    const outboxEvents: Array<Record<string, unknown>> = [];

    const txMock = {
      formSubmission: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) => {
            const row = {
              id: 'sub-new',
              syncVersion: 1,
              createdAt: new Date(),
              ...data,
            };
            createdSubmissions.push(row);
            return Promise.resolve(row);
          }),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: 'sub-draft',
              syncVersion: 2,
              createdAt: new Date(),
              ...data,
            }),
          ),
      },
      payment: {
        findFirst: jest
          .fn()
          .mockResolvedValue(overrides?.existingDraft ?? null),
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) => {
            const row = {
              id: 'pay-new',
              invoiceNumber: 42,
              verifiedAt: null,
              settledAt: null,
              ...data,
            };
            createdPayments.push(row);
            return Promise.resolve(row);
          }),
        update: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({
              id: 'pay-draft',
              invoiceNumber: 7,
              verifiedAt: null,
              settledAt: null,
              ...data,
            }),
          ),
      },
      outboxEvent: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) => {
            outboxEvents.push(data);
            return Promise.resolve(data);
          }),
      },
    };

    const prismaMock = {
      form: { findUnique: jest.fn().mockResolvedValue(form) },
      product: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'prod-1',
          title: 'دوره',
          price: 500000,
          specialPrice: 400000,
        }),
      },
      $transaction: jest
        .fn()
        .mockImplementation((cb: (tx: typeof txMock) => Promise<unknown>) =>
          cb(txMock),
        ),
    };

    const productsMock = {
      finalPrice: (p: { price: number; specialPrice?: number | null }) =>
        p.specialPrice ?? p.price,
    };

    const service = new FormEngineService(
      prismaMock as unknown as PrismaService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      productsMock as never,
    );

    return {
      service,
      createdSubmissions,
      createdPayments,
      outboxEvents,
      txMock,
    };
  };

  it('rejects non-payment forms and missing/invalid mobile numbers', async () => {
    const nonPayment = makeService({ form: { paymentEnabled: false } });
    await expect(
      nonPayment.service.createOrder('sale', { mobile: '09123456789' }),
    ).rejects.toThrow(BadRequestException);

    const missingMobile = makeService();
    await expect(missingMobile.service.createOrder('sale', {})).rejects.toThrow(
      /شماره موبایل/,
    );

    const badMobile = makeService();
    await expect(
      badMobile.service.createOrder('sale', { mobile: '12345' }),
    ).rejects.toThrow(/معتبر/);
  });

  it('creates a PENDING order with only mobile (optional other fields) and syncs on Edge', async () => {
    process.env.NODE_ROLE = 'EDGE';
    const { service, createdSubmissions, createdPayments, outboxEvents } =
      makeService();

    const result = await service.createOrder('sale', {
      mobile: '+98 912 345 6789',
      quantity: '۲',
    });

    expect(result).toEqual({
      ok: true,
      orderId: 'pay-new',
      paymentId: 'pay-new',
      submissionId: 'sub-new',
      invoiceNumber: 42,
      productId: 'prod-1',
      quantity: 2,
      amount: 800000,
      status: 'PENDING',
    });
    expect(createdSubmissions[0].payload).toMatchObject({
      mobile: '09123456789',
      productId: 'prod-1',
      quantity: 2,
    });
    expect(createdPayments[0]).toMatchObject({
      status: 'PENDING',
      amount: 800000,
      quantity: 2,
      unitPrice: 500000,
      unitSpecialPrice: 400000,
    });
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].eventType).toBe('form.submission.sync');
  });

  it('updates an existing PENDING draft order when submissionId is supplied', async () => {
    process.env.NODE_ROLE = 'MASTER';
    const { service, createdSubmissions, txMock } = makeService({
      existingDraft: {
        id: 'pay-draft',
        submissionId: 'sub-draft',
        submission: {
          id: 'sub-draft',
          payload: { mobile: '09123456789', utm_source: 'instagram' },
        },
      },
    });

    const result = await service.createOrder('sale', {
      submissionId: 'sub-draft',
      mobile: '09123456789',
      fullName: 'علی رضایی',
      quantity: 1,
    });

    expect(result.orderId).toBe('pay-draft');
    expect(result.submissionId).toBe('sub-draft');
    expect(createdSubmissions).toHaveLength(0);
    expect(txMock.formSubmission.update).toHaveBeenCalledTimes(1);
    const updateCalls = txMock.formSubmission.update.mock.calls as Array<
      [{ where: { id: string }; data: { payload: Record<string, unknown> } }]
    >;
    const updateArg = updateCalls[0][0];
    expect(updateArg.where).toEqual({ id: 'sub-draft' });
    expect(updateArg.data.payload).toMatchObject({
      mobile: '09123456789',
      fullName: 'علی رضایی',
      utm_source: 'instagram',
      productId: 'prod-1',
      quantity: 1,
    });
  });
});
