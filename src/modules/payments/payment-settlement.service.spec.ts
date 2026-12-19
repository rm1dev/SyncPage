import { Payment, PaymentStatus } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WebhookService } from '../form-engine/webhook.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { PaypingPaymentStatus, PaypingService } from './payping.service';

interface PaymentRecord extends Payment {
  form: { key: string };
}

function makePayment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  const now = new Date('2026-12-15T12:00:00.000Z');
  return {
    id: 'pay-1',
    submissionId: 'sub-1',
    formId: 'form-1',
    productId: 'prod-1',
    edgeNodeId: null,
    invoiceNumber: 101,
    quantity: 1,
    unitPrice: 250000,
    unitSpecialPrice: null,
    amount: 250000,
    status: PaymentStatus.PENDING,
    payCode: 'pay-code-1',
    refId: null,
    clientRefId: 'pay-1',
    cardNumber: null,
    cardHashPan: null,
    errorMessage: null,
    verifiedAt: null,
    settledAt: null,
    verificationAttempts: 0,
    nextVerificationAt: null,
    createdAt: now,
    updatedAt: now,
    form: { key: 'landing_form' },
    ...overrides,
  };
}

function createHarness(initialPayment: PaymentRecord) {
  let row: PaymentRecord = { ...initialPayment };
  let syncVersion = 1;
  const outboxEvents: Array<Record<string, unknown>> = [];

  const matchesWhere = (where: Record<string, unknown>): boolean => {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.payCode !== undefined && row.payCode !== where.payCode) {
      return false;
    }
    if (where.status !== undefined) {
      if (typeof where.status === 'string') {
        if (row.status !== where.status) return false;
      } else {
        const inList = (where.status as { in?: PaymentStatus[] }).in;
        if (inList && !inList.includes(row.status)) return false;
      }
    }
    if (where.verifiedAt !== undefined) {
      if (where.verifiedAt === null && row.verifiedAt !== null) return false;
      if (
        typeof where.verifiedAt === 'object' &&
        where.verifiedAt !== null &&
        'not' in where.verifiedAt &&
        (where.verifiedAt as { not: null }).not === null &&
        row.verifiedAt === null
      ) {
        return false;
      }
    }
    if (where.refId !== undefined && row.refId !== where.refId) return false;
    if (Array.isArray(where.OR)) {
      const orMatched = where.OR.some((branch) =>
        matchesWhere(branch as Record<string, unknown>),
      );
      if (!orMatched) return false;
    }
    if (
      where.verificationAttempts !== undefined &&
      row.verificationAttempts !== where.verificationAttempts
    ) {
      return false;
    }
    if (
      where.nextVerificationAt !== undefined &&
      row.nextVerificationAt !== where.nextVerificationAt
    ) {
      return false;
    }
    return true;
  };

  const txMock = {
    $queryRaw: jest.fn().mockImplementation(() => {
      if (
        row.nextVerificationAt &&
        row.nextVerificationAt.getTime() <= Date.now()
      ) {
        return Promise.resolve([{ id: row.id }]);
      }
      return Promise.resolve([]);
    }),
    payment: {
      findUniqueOrThrow: jest.fn().mockImplementation(() => {
        return Promise.resolve({ ...row });
      }),
      update: jest.fn().mockImplementation(({ data }) => {
        row = {
          ...row,
          ...(data as Partial<PaymentRecord>),
          updatedAt: new Date(),
        };
        return Promise.resolve({ ...row });
      }),
      updateMany: jest.fn().mockImplementation(({ where, data }) => {
        if (!matchesWhere(where as Record<string, unknown>)) {
          return Promise.resolve({ count: 0 });
        }
        row = {
          ...row,
          ...(data as Partial<PaymentRecord>),
          updatedAt: new Date(),
        };
        return Promise.resolve({ count: 1 });
      }),
    },
    formSubmission: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn().mockImplementation(() => {
        syncVersion += 1;
        return Promise.resolve({
          id: row.submissionId,
          formId: row.formId,
          edgeNodeId: row.edgeNodeId,
          payload: { mobile: '09120000000' },
          createdAt: row.createdAt,
          updatedAt: new Date(),
          otpStatus: 'NOT_REQUIRED',
          syncVersion,
          verifiedAt: null,
          webhookStatus: 'SENT',
          webhookAttempts: 0,
          webhookLastError: null,
        });
      }),
    },
    outboxEvent: {
      create: jest.fn().mockImplementation(({ data }) => {
        outboxEvents.push(data as Record<string, unknown>);
        return Promise.resolve(data);
      }),
    },
  };

  const prismaMock = {
    payment: {
      updateMany: txMock.payment.updateMany,
      findUniqueOrThrow: txMock.payment.findUniqueOrThrow,
      findMany: jest.fn().mockImplementation(() => {
        if (
          row.nextVerificationAt &&
          row.nextVerificationAt.getTime() <= Date.now()
        ) {
          return Promise.resolve([{ id: row.id }]);
        }
        return Promise.resolve([]);
      }),
    },
    $transaction: jest
      .fn()
      .mockImplementation(
        async (callback: (tx: typeof txMock) => Promise<unknown>) =>
          callback(txMock),
      ),
  };

  const paypingMock = {
    verifyPayment: jest.fn(),
    getPaymentReport: jest.fn(),
    reversePayment: jest.fn(),
  };

  const webhookMock = {
    enqueuePaymentWebhook: jest.fn().mockResolvedValue(undefined),
    triggerPaymentWebhookFlush: jest.fn(),
  };

  const service = new PaymentSettlementService(
    prismaMock as unknown as PrismaService,
    paypingMock as unknown as PaypingService,
    webhookMock as unknown as WebhookService,
  );

  return {
    service,
    paypingMock,
    webhookMock,
    outboxEvents,
    getRow: () => row,
  };
}

describe('PaymentSettlementService', () => {
  const originalNodeRole = process.env.NODE_ROLE;

  beforeEach(() => {
    process.env.NODE_ROLE = 'MASTER';
  });

  afterEach(() => {
    if (originalNodeRole === undefined) {
      delete process.env.NODE_ROLE;
    } else {
      process.env.NODE_ROLE = originalNodeRole;
    }
    jest.restoreAllMocks();
  });

  it('marks payment COMPLETED immediately on 200 OK verify without calling report and enqueues webhook on Master', async () => {
    const { service, paypingMock, webhookMock, getRow } =
      createHarness(makePayment());
    paypingMock.verifyPayment.mockResolvedValue({
      success: true,
      amount: 250000,
      clientRefId: 'pay-1',
      paymentRefId: 2168142160,
      cardNumber: '603799******1234',
      cardHashPan: 'hash-pan',
    });

    const result = await service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );

    expect(paypingMock.verifyPayment).toHaveBeenCalledTimes(1);
    expect(paypingMock.getPaymentReport).not.toHaveBeenCalled();
    expect(result.status).toBe(PaymentStatus.COMPLETED);
    expect(result.refId).toBe('2168142160');
    expect(result.verifiedAt).toBeInstanceOf(Date);
    expect(result.settledAt).toBeInstanceOf(Date);
    expect(result.nextVerificationAt).toBeNull();
    expect(getRow().errorMessage).toBeNull();
    expect(webhookMock.enqueuePaymentWebhook).toHaveBeenCalledTimes(1);
    expect(webhookMock.triggerPaymentWebhookFlush).toHaveBeenCalledTimes(1);
  });

  it('enqueues submission sync outbox when payment completes on Edge', async () => {
    process.env.NODE_ROLE = 'EDGE';
    const { service, paypingMock, webhookMock, outboxEvents } =
      createHarness(makePayment());
    paypingMock.verifyPayment.mockResolvedValue({
      success: true,
      alreadyVerified: true,
      amount: 250000,
      clientRefId: 'pay-1',
      paymentRefId: 2168142160,
      cardNumber: '603799******1234',
    });

    const result = await service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );

    expect(result.status).toBe(PaymentStatus.COMPLETED);
    expect(paypingMock.getPaymentReport).not.toHaveBeenCalled();
    expect(webhookMock.enqueuePaymentWebhook).not.toHaveBeenCalled();
    expect(webhookMock.triggerPaymentWebhookFlush).not.toHaveBeenCalled();
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].eventType).toBe('form.submission.sync');
  });

  it('reverses payment on verified amount mismatch', async () => {
    const { service, paypingMock, webhookMock } = createHarness(makePayment());
    paypingMock.verifyPayment.mockResolvedValue({
      success: true,
      amount: 100000,
      clientRefId: 'pay-1',
      paymentRefId: 2168142160,
    });
    paypingMock.reversePayment.mockResolvedValue({ success: true });

    const result = await service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );

    expect(paypingMock.reversePayment).toHaveBeenCalledWith(
      '2168142160',
      'pay-code-1',
      expect.anything(),
    );
    expect(result.status).toBe(PaymentStatus.REVERSED);
    expect(result.nextVerificationAt).toBeNull();
    expect(webhookMock.enqueuePaymentWebhook).not.toHaveBeenCalled();
    expect(webhookMock.triggerPaymentWebhookFlush).not.toHaveBeenCalled();
  });

  it('marks payment FAILED immediately on non-retryable verify rejection when report is not settled', async () => {
    const { service, paypingMock } = createHarness(makePayment());
    paypingMock.verifyPayment.mockResolvedValue({
      success: false,
      retryable: false,
      errorMessage: 'تراکنش نامعتبر است',
    });
    paypingMock.getPaymentReport.mockResolvedValue({
      code: 'pay-code-1',
      amount: 2500000,
      clientRefId: 'pay-1',
      refId: '2168142160',
      paymentStatus: PaypingPaymentStatus.Failed,
    });

    const result = await service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );

    expect(result.status).toBe(PaymentStatus.FAILED);
    expect(result.nextVerificationAt).toBeNull();
    expect(result.errorMessage).toBe('تراکنش نامعتبر است');
  });

  it('retries retryable verify errors with 15s initial delay and reconciles AwaitingSettlement or numeric refId', async () => {
    const nowMs = Date.now();
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(nowMs);
    const { service, paypingMock, getRow } = createHarness(makePayment());

    paypingMock.verifyPayment.mockResolvedValueOnce({
      success: false,
      retryable: true,
      errorMessage: 'در حال پردازش',
    });
    paypingMock.getPaymentReport.mockResolvedValueOnce(null);

    const pending = await service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );
    expect(pending.status).toBe(PaymentStatus.PENDING);
    expect(pending.verificationAttempts).toBe(1);
    expect(pending.nextVerificationAt?.getTime()).toBe(nowMs + 15_000);

    // Next retry hits 502 on verify, but report confirms AwaitingSettlement (15) with numeric refId
    dateSpy.mockReturnValue(nowMs + 20_000);
    paypingMock.verifyPayment.mockResolvedValueOnce({
      success: false,
      retryable: true,
      errorMessage: 'Bad Gateway',
    });
    paypingMock.getPaymentReport.mockResolvedValueOnce({
      code: 'pay-code-1',
      amount: 2500000,
      clientRefId: 'pay-1',
      refId: 2168142160,
      paymentStatus: PaypingPaymentStatus.AwaitingSettlement,
      cardNo: '603799******1234',
    });

    await service.retryDuePayments();
    const completed = getRow();
    expect(completed.status).toBe(PaymentStatus.COMPLETED);
    expect(completed.refId).toBe('2168142160');
    expect(completed.cardNumber).toBe('603799******1234');
    expect(completed.nextVerificationAt).toBeNull();

    // Also reconciles when report reports Succeeded (25) during fallback
    const succeededHarness = createHarness(
      makePayment({
        refId: '2168142160',
        verificationAttempts: 1,
        nextVerificationAt: new Date(nowMs + 15_000),
      }),
    );
    succeededHarness.paypingMock.verifyPayment.mockResolvedValueOnce({
      success: false,
      retryable: true,
      errorMessage: 'Bad Gateway',
    });
    succeededHarness.paypingMock.getPaymentReport.mockResolvedValueOnce({
      code: 'pay-code-1',
      amount: 2500000,
      clientRefId: 'pay-1',
      refId: 2168142160,
      paymentStatus: PaypingPaymentStatus.Succeeded,
      cardNo: '603799******1234',
    });

    await succeededHarness.service.retryDuePayments();
    expect(succeededHarness.getRow().status).toBe(PaymentStatus.COMPLETED);
    expect(succeededHarness.getRow().refId).toBe('2168142160');
  });

  it('marks payment FAILED once retry schedule is exhausted', async () => {
    const { service, paypingMock, getRow } = createHarness(
      makePayment({
        refId: '2168142160',
        verificationAttempts: 6,
        nextVerificationAt: new Date(Date.now() - 1000),
      }),
    );
    paypingMock.verifyPayment.mockResolvedValue({
      success: false,
      retryable: true,
      errorMessage: 'Timeout',
    });
    paypingMock.getPaymentReport.mockResolvedValue(null);

    await service.retryDuePayments();

    const row = getRow();
    expect(row.status).toBe(PaymentStatus.FAILED);
    expect(row.verificationAttempts).toBe(7);
    expect(row.nextVerificationAt).toBeNull();
    expect(row.errorMessage).toBe('Timeout');
  });

  it('marks payment FAILED immediately on null refId (status=0) and syncs on Edge', async () => {
    process.env.NODE_ROLE = 'EDGE';
    const { service, paypingMock, outboxEvents } = createHarness(makePayment());

    const result = await service.receiveCallback('pay-1', 'pay-code-1', null);

    expect(paypingMock.verifyPayment).not.toHaveBeenCalled();
    expect(result.status).toBe(PaymentStatus.FAILED);
    expect(result.nextVerificationAt).toBeNull();
    expect(result.errorMessage).toBe('پرداخت در درگاه موفق نبوده است.');
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].eventType).toBe('form.submission.sync');
  });

  it('heals legacy stuck payments (verifiedAt set while PENDING) even when report is null, and honors Reversed report', async () => {
    const verifiedAt = new Date('2026-12-15T10:00:00.000Z');
    const stuckHarness = createHarness(
      makePayment({
        refId: '2168142160',
        verifiedAt,
        nextVerificationAt: new Date(Date.now() + 3_600_000),
      }),
    );
    stuckHarness.paypingMock.getPaymentReport.mockResolvedValue(null);

    const healed = await stuckHarness.service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );
    expect(healed.status).toBe(PaymentStatus.COMPLETED);
    expect(healed.settledAt).toBeInstanceOf(Date);
    expect(healed.nextVerificationAt).toBeNull();
    expect(
      stuckHarness.webhookMock.enqueuePaymentWebhook,
    ).toHaveBeenCalledTimes(1);
    expect(
      stuckHarness.webhookMock.triggerPaymentWebhookFlush,
    ).toHaveBeenCalledTimes(1);

    const reversedHarness = createHarness(
      makePayment({
        refId: '2168142160',
        verifiedAt,
        nextVerificationAt: new Date(Date.now() + 3_600_000),
      }),
    );
    reversedHarness.paypingMock.getPaymentReport.mockResolvedValue({
      code: 'pay-code-1',
      amount: 2500000,
      clientRefId: 'pay-1',
      refId: '2168142160',
      paymentStatus: PaypingPaymentStatus.Reversed,
    });

    const reversed = await reversedHarness.service.receiveCallback(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );
    expect(reversed.status).toBe(PaymentStatus.REVERSED);
    expect(reversed.nextVerificationAt).toBeNull();
  });
});
