import axios, { AxiosError, AxiosHeaders, AxiosResponse } from 'axios';
import { PrismaService } from '../../common/prisma/prisma.service';
import { WebhookService } from './webhook.service';

jest.mock('axios', () => {
  const actual = jest.requireActual<typeof import('axios')>('axios');
  const fn = Object.assign(jest.fn(), {
    AxiosError: actual.AxiosError,
    AxiosHeaders: actual.AxiosHeaders,
    isAxiosError: actual.isAxiosError,
    post: jest.fn(),
  });
  return Object.assign(fn, { __esModule: true, default: fn });
});

type AxiosRequestConfigArg = {
  method: string;
  url: string;
  data?: string;
  headers: Record<string, string>;
  beforeRedirect?: (options: {
    protocol: string;
    hostname: string;
    port?: string | number;
    headers?: Record<string, unknown>;
  }) => void;
};

describe('WebhookService', () => {
  const axiosMock = axios as unknown as jest.Mock<
    Promise<unknown>,
    [AxiosRequestConfigArg]
  >;
  let service: WebhookService;
  let recordedInvocations: Array<Record<string, unknown>>;
  let prismaMock: {
    $transaction: jest.Mock;
    webhookInvocation: { create: jest.Mock; findFirst: jest.Mock };
    formSubmission: {
      findUnique: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    payment: { findMany: jest.Mock };
    product: { findUnique: jest.Mock };
    outboxEvent: { findMany: jest.Mock; update: jest.Mock };
  };

  const baseForm = {
    title: 'فرم فروش',
    key: 'sale_form',
    slug: 'sale',
    webhookUrl:
      'https://user:pass@crm.example.com/orders?invoice=$invoice_id$&api_key=secret_q#frag',
    webhookMethod: 'POST',
    webhookHeaders: {
      Authorization: 'Bearer super-secret-token-123',
      'X-User-Token': 'crm-secret-xyz',
      'Content-Type': 'application/json',
    },
    webhookBodyTemplate: '{"invoice":$invoice_id$,"mobile":"$mobile$"}',
    sendUtmToWebhook: true,
    sendUtmToSheet: true,
  };

  const baseSubmission = {
    id: 'sub-1',
    createdAt: new Date('2026-12-15T10:00:00.000Z'),
    payload: {
      mobile: '09123456789',
    },
    payment: {
      id: 'pay-1',
      invoiceNumber: 105,
      productId: 'prod-1',
      quantity: 1,
      unitPrice: 250000,
      unitSpecialPrice: null,
      amount: 250000,
      status: 'COMPLETED',
      refId: '2168142160',
      verifiedAt: new Date('2026-12-15T10:01:00.000Z'),
      settledAt: new Date('2026-12-15T10:01:00.000Z'),
      product: {
        id: 'prod-1',
        sku: 'SKU-1',
        title: 'پکیج',
        price: 250000,
        specialPrice: null,
      },
    },
  };

  beforeEach(() => {
    axiosMock.mockReset();
    recordedInvocations = [];
    prismaMock = {
      $transaction: jest.fn(),
      webhookInvocation: {
        create: jest.fn().mockImplementation(({ data }) => {
          const payload = data as Record<string, unknown>;
          recordedInvocations.push(payload);
          return Promise.resolve(payload);
        }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      formSubmission: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      payment: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      product: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      outboxEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    service = new WebhookService(prismaMock as unknown as PrismaService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('records sanitized requestUrl, responseBody, and responseHeaders when custom headers are present', async () => {
    axiosMock.mockResolvedValue({
      status: 200,
      data: {
        ok: true,
        format: 'application/json',
        echoedAuth: 'Bearer super-secret-token-123',
        echoedToken: 'crm-secret-xyz',
      },
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'req-42',
        authorization: 'Bearer super-secret-token-123',
        'set-cookie': 'session=secret-cookie',
        'x-user-token': 'crm-secret-xyz',
        'x-debug': 'token=super-secret-token-123',
      },
    });

    await service.dispatch(baseForm, baseSubmission);

    expect(recordedInvocations).toHaveLength(1);
    const inv = recordedInvocations[0];
    expect(inv.success).toBe(true);
    expect(inv.requestUrl).toBe(
      'https://crm.example.com/orders?invoice=105&api_key=%5Bredacted%5D',
    );
    expect(inv.requestBody).toBe('{"invoice":105,"mobile":"09123456789"}');
    expect(inv.requestUrl).not.toContain('user:pass');
    expect(inv.requestUrl).not.toContain('#frag');
    expect(inv.requestUrl).not.toContain('Webhook URL omitted');

    const body = String(inv.responseBody);
    expect(body).toContain('"ok":true');
    expect(body).toContain('application/json');
    expect(body).not.toContain('super-secret-token-123');
    expect(body).not.toContain('crm-secret-xyz');
    expect(body).not.toContain('Response omitted');

    const headers = inv.responseHeaders as Record<string, string>;
    expect(headers).toEqual({
      'content-type': 'application/json',
      'x-request-id': 'req-42',
      'x-debug': 'token=[redacted]',
    });
  });

  it('records sanitized error response details on HTTP 422 failure with custom headers', async () => {
    jest.spyOn(global, 'setTimeout').mockImplementation((cb: () => void) => {
      cb();
      return 0 as unknown as NodeJS.Timeout;
    });

    const errResponse: AxiosResponse = {
      status: 422,
      statusText: 'Unprocessable Entity',
      data: {
        message: 'Invalid invoice payload',
        echoed: 'super-secret-token-123',
      },
      headers: {
        'content-type': 'application/json',
        'x-error-id': 'err-101',
        'x-user-token': 'crm-secret-xyz',
      },
      config: { headers: new AxiosHeaders() },
    };
    axiosMock.mockRejectedValue(
      new AxiosError(
        'Request failed with status code 422',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        errResponse,
      ),
    );

    await service.dispatch(
      {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders?invoice=$invoice_id$',
      },
      baseSubmission,
    );

    expect(recordedInvocations).toHaveLength(3);
    const inv = recordedInvocations[0];
    expect(inv.success).toBe(false);
    expect(inv.responseStatus).toBe(422);
    expect(inv.error).toBe('Webhook request failed (HTTP 422)');
    expect(inv.requestUrl).toBe('https://crm.example.com/orders?invoice=105');
    expect(inv.requestBody).toBe('{"invoice":105,"mobile":"09123456789"}');
    expect(String(inv.responseBody)).toContain('Invalid invoice payload');
    expect(String(inv.responseBody)).not.toContain('super-secret-token-123');
    expect(inv.responseHeaders).toEqual({
      'content-type': 'application/json',
      'x-error-id': 'err-101',
    });
  });

  it('records sanitized requestUrl and response on retryFailedWebhook for completed payment', async () => {
    prismaMock.formSubmission.findUnique.mockResolvedValue({
      ...baseSubmission,
      webhookAttempts: 1,
      form: {
        ...baseForm,
        paymentEnabled: true,
        webhookUrl: 'https://crm.example.com/orders?invoice=$invoice_id$',
        webhookHeaders: {
          Authorization: 'Bearer super-secret-token-123',
          'Content-Type': 'application/json',
        },
      },
    });
    axiosMock.mockResolvedValue({
      status: 201,
      data: { created: true, orderId: 9001 },
      headers: {
        'content-type': 'application/json',
        'x-trace-id': 'trace-9',
        authorization: 'Bearer super-secret-token-123',
      },
    });

    const res = await service.retryFailedWebhook('sub-1');

    expect(res).toEqual({ success: true });
    expect(recordedInvocations).toHaveLength(1);
    const inv = recordedInvocations[0];
    expect(inv.requestUrl).toBe('https://crm.example.com/orders?invoice=105');
    expect(inv.requestBody).toBe('{"invoice":105,"mobile":"09123456789"}');
    expect(inv.responseBody).toBe('{"created":true,"orderId":9001}');
    expect(inv.responseHeaders).toEqual({
      'content-type': 'application/json',
      'x-trace-id': 'trace-9',
    });
  });

  it('keeps stripping configured custom headers on cross-origin redirects', async () => {
    axiosMock.mockResolvedValue({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });

    await service.dispatch(
      {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders',
      },
      baseSubmission,
    );

    const requestConfig = axiosMock.mock.calls[0]?.[0];
    expect(requestConfig).toBeDefined();
    expect(typeof requestConfig?.beforeRedirect).toBe('function');

    const sameOriginHeaders: Record<string, unknown> = {
      authorization: 'Bearer super-secret-token-123',
      'x-user-token': 'crm-secret-xyz',
      'user-agent': 'SyncPage-Webhook/1.0',
    };
    requestConfig.beforeRedirect?.({
      protocol: 'https:',
      hostname: 'crm.example.com',
      headers: sameOriginHeaders,
    });
    expect(sameOriginHeaders.authorization).toBe(
      'Bearer super-secret-token-123',
    );
    expect(sameOriginHeaders['x-user-token']).toBe('crm-secret-xyz');

    const crossOriginHeaders: Record<string, unknown> = {
      authorization: 'Bearer super-secret-token-123',
      'x-user-token': 'crm-secret-xyz',
      'user-agent': 'SyncPage-Webhook/1.0',
    };
    requestConfig.beforeRedirect?.({
      protocol: 'https:',
      hostname: 'evil.example.net',
      headers: crossOriginHeaders,
    });
    expect(crossOriginHeaders.authorization).toBeUndefined();
    expect(crossOriginHeaders['x-user-token']).toBeUndefined();
    expect(crossOriginHeaders['user-agent']).toBe('SyncPage-Webhook/1.0');
  });

  it('commits payment webhook attempt 1 immediately outside DB transaction and processes concurrent events without head-of-line blocking', async () => {
    const flushMicrotasks = async () => {
      for (let i = 0; i < 20; i++) {
        await Promise.resolve();
      }
    };
    const pendingTimers: Array<() => void> = [];
    jest.spyOn(global, 'setTimeout').mockImplementation((cb: () => void) => {
      pendingTimers.push(cb);
      return 0 as unknown as NodeJS.Timeout;
    });

    const eventA = {
      id: 'evt-a',
      payload: { submissionId: 'sub-a' },
      attempts: 0,
    };
    const eventB = {
      id: 'evt-b',
      payload: { submissionId: 'sub-b' },
      attempts: 0,
    };

    prismaMock.outboxEvent.findMany
      .mockResolvedValueOnce([eventA])
      .mockResolvedValueOnce([eventB]);

    prismaMock.formSubmission.findUnique.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve({
          ...baseSubmission,
          id: where.id,
          form: {
            ...baseForm,
            webhookUrl: 'https://crm.example.com/orders?invoice=$invoice_id$',
          },
        }),
    );

    const fail400: AxiosResponse = {
      status: 400,
      statusText: 'Bad Request',
      data: { error: 'bad price' },
      headers: { 'content-type': 'application/json' },
      config: { headers: new AxiosHeaders() },
    };
    axiosMock
      .mockRejectedValueOnce(
        new AxiosError(
          'Bad Request',
          'ERR_BAD_REQUEST',
          undefined,
          undefined,
          fail400,
        ),
      )
      .mockResolvedValueOnce({
        status: 200,
        data: { ok: true, id: 'sub-b' },
        headers: { 'content-type': 'application/json' },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: { ok: true, id: 'sub-a' },
        headers: { 'content-type': 'application/json' },
      });

    await service.flushPaymentWebhooks();
    await flushMicrotasks();

    // Attempt 1 for sub-a must already be committed while sub-a is sleeping before Attempt 2
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(pendingTimers).toHaveLength(1);
    expect(recordedInvocations).toHaveLength(1);
    expect(recordedInvocations[0]).toMatchObject({
      submissionId: 'sub-a',
      attempt: 1,
      success: false,
      responseStatus: 400,
    });
    expect(prismaMock.outboxEvent.update).not.toHaveBeenCalled();

    // A second flush tick dispatches evt-b concurrently without waiting for evt-a's 60s retry sleep
    await service.flushPaymentWebhooks();
    await flushMicrotasks();

    expect(prismaMock.outboxEvent.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          id: { notIn: ['evt-a'] },
        }) as Record<string, unknown>,
      }),
    );
    expect(recordedInvocations).toHaveLength(2);
    expect(recordedInvocations[1]).toMatchObject({
      submissionId: 'sub-b',
      attempt: 1,
      success: true,
      responseStatus: 200,
    });
    expect(prismaMock.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-b' },
      data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
    });

    // Release evt-a retry timer and verify Attempt 2 finishes and marks evt-a SENT
    pendingTimers.shift()?.();
    await flushMicrotasks();

    expect(recordedInvocations).toHaveLength(3);
    expect(recordedInvocations[2]).toMatchObject({
      submissionId: 'sub-a',
      attempt: 2,
      success: true,
      responseStatus: 200,
    });
    expect(prismaMock.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-a' },
      data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
    });
  });

  it('skips duplicate payment webhook delivery when a successful invocation already exists', async () => {
    prismaMock.outboxEvent.findMany.mockResolvedValueOnce([
      { id: 'evt-dup', payload: { submissionId: 'sub-dup' }, attempts: 0 },
    ]);
    prismaMock.formSubmission.findUnique.mockResolvedValueOnce({
      ...baseSubmission,
      id: 'sub-dup',
      form: {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders',
      },
    });
    prismaMock.webhookInvocation.findFirst.mockResolvedValueOnce({
      id: 'inv-existing',
    });

    await service.flushPaymentWebhooks();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(axiosMock).not.toHaveBeenCalled();
    expect(prismaMock.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-dup' },
      data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
    });
  });

  it('marks poison payment webhook outbox event as FAILED after max attempts', async () => {
    prismaMock.outboxEvent.findMany.mockResolvedValueOnce([
      {
        id: 'evt-poison',
        payload: { submissionId: 'sub-poison' },
        attempts: 2,
      },
    ]);
    prismaMock.formSubmission.findUnique.mockRejectedValueOnce(
      new Error('DB read error'),
    );

    await service.flushPaymentWebhooks();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    expect(prismaMock.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-poison' },
      data: {
        attempts: { increment: 1 },
        lastError: 'DB read error',
        status: 'FAILED',
      },
    });
  });

  it('strips NUL bytes from responseBody and responseHeaders', async () => {
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: 'ok\0body',
      headers: {
        'content-type': 'application/json',
        'x-meta': 'val\0with\0nul',
      },
    });

    await service.dispatch(
      {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders',
      },
      baseSubmission,
    );

    expect(recordedInvocations).toHaveLength(1);
    expect(recordedInvocations[0].responseBody).toBe('okbody');
    expect(recordedInvocations[0].responseHeaders).toEqual({
      'content-type': 'application/json',
      'x-meta': 'valwithnul',
    });
  });

  it('records serialized default payment JSON when webhookBodyTemplate is omitted', async () => {
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });

    await service.dispatch(
      {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders',
        webhookBodyTemplate: null,
      },
      baseSubmission,
    );

    expect(recordedInvocations).toHaveLength(1);
    const recordedBody = JSON.parse(
      String(recordedInvocations[0].requestBody),
    ) as {
      formKey: string;
      submissionId: string;
      payload: Record<string, unknown>;
      payment: { invoiceNumber: number; refId: string; amount: number };
    };
    expect(recordedBody.formKey).toBe('sale_form');
    expect(recordedBody.submissionId).toBe('sub-1');
    expect(recordedBody.payload).toEqual({ mobile: '09123456789' });
    expect(recordedBody.payment).toMatchObject({
      invoiceNumber: 105,
      refId: '2168142160',
      amount: 250000,
    });
  });

  it('records null requestBody for GET webhooks', async () => {
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });

    await service.dispatch(
      {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders?invoice=$invoice_id$',
        webhookMethod: 'GET',
      },
      baseSubmission,
    );

    expect(recordedInvocations).toHaveLength(1);
    expect(recordedInvocations[0].requestBody).toBeNull();
  });

  it('scrubs secrets, strips NUL bytes, and truncates long requestBody values', async () => {
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });

    const longPadding = 'x'.repeat(10_200);
    await service.dispatch(
      {
        ...baseForm,
        webhookUrl: 'https://crm.example.com/orders',
        webhookHeaders: {
          ...baseForm.webhookHeaders,
          'Content-Type': 'text/plain',
        },
        webhookBodyTemplate: '$note$',
      },
      {
        ...baseSubmission,
        payload: {
          note: `bearer=super-secret-token-123\0-${longPadding}`,
        },
      },
    );

    expect(recordedInvocations).toHaveLength(1);
    const recorded = String(recordedInvocations[0].requestBody);
    expect(recorded).toContain('bearer=[redacted]-');
    expect(recorded).not.toContain('super-secret-token-123');
    expect(recorded).not.toContain('\0');
    expect(recorded.endsWith('\n[truncated]')).toBe(true);
    expect(recorded.length).toBeLessThanOrEqual(
      10_000 + '\n[truncated]'.length,
    );
  });

  it('records sanitized requestBody and error response on failed retryFailedWebhook', async () => {
    prismaMock.formSubmission.findUnique.mockResolvedValueOnce({
      ...baseSubmission,
      webhookAttempts: 1,
      form: {
        ...baseForm,
        paymentEnabled: true,
        webhookUrl: 'https://crm.example.com/orders?invoice=$invoice_id$',
      },
    });

    const errResponse: AxiosResponse = {
      status: 400,
      statusText: 'Bad Request',
      data: { errors: { _: ['قیمت انتخاب شده مجاز نیست'] } },
      headers: { 'content-type': 'application/json' },
      config: { headers: new AxiosHeaders() },
    };
    axiosMock.mockRejectedValueOnce(
      new AxiosError(
        'Request failed with status code 400',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        errResponse,
      ),
    );

    await expect(service.retryFailedWebhook('sub-1')).rejects.toThrow(
      'Webhook request failed (HTTP 400)',
    );

    expect(recordedInvocations).toHaveLength(1);
    expect(recordedInvocations[0]).toMatchObject({
      submissionId: 'sub-1',
      attempt: 2,
      success: false,
      requestBody: '{"invoice":105,"mobile":"09123456789"}',
      responseStatus: 400,
      responseBody: '{"errors":{"_":["قیمت انتخاب شده مجاز نیست"]}}',
    });
  });

  it('dispatches abandoned cart webhook outbox with kind ABANDONED_CART and skips when paid', async () => {
    const flushMicrotasks = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };

    prismaMock.outboxEvent.findMany.mockResolvedValueOnce([
      {
        id: 'evt-ab-1',
        payload: {
          submissionId: 'sub-ab-1',
          formId: 'form-1',
          productId: 'prod-1',
          phone: '09123456789',
          cutoffKey: '2026-12-30',
          windowStart: '2026-12-29T00:00:00.000Z',
          windowEnd: '2026-12-30T00:00:00.000Z',
        },
        attempts: 0,
      },
    ]);
    prismaMock.formSubmission.findUnique.mockResolvedValueOnce({
      id: 'sub-ab-1',
      createdAt: new Date('2026-12-29T14:00:00.000Z'),
      payload: { mobile: '09123456789', productId: 'prod-1' },
      payment: {
        ...baseSubmission.payment,
        status: 'FAILED',
        refId: null,
        errorMessage: 'لغو توسط کاربر',
        verifiedAt: null,
        settledAt: null,
      },
      form: {
        ...baseForm,
        paymentEnabled: true,
        abandonedCartEnabled: true,
        abandonedWebhookUrl: 'https://crm.example.com/abandoned',
        abandonedWebhookMethod: 'POST',
        abandonedWebhookHeaders: { 'Content-Type': 'application/json' },
        abandonedWebhookBodyTemplate:
          '{"event":"$webhook_event$","mobile":"$mobile$","paid":"$payment_paid$","status":"$payment_status$","error":"$payment_error$"}',
        formProducts: [],
      },
    });
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });

    await service.flushAbandonedWebhooks();
    await flushMicrotasks();

    expect(recordedInvocations).toHaveLength(1);
    expect(recordedInvocations[0]).toMatchObject({
      submissionId: 'sub-ab-1',
      kind: 'ABANDONED_CART',
      success: true,
      requestUrl: 'https://crm.example.com/abandoned',
      requestBody:
        '{"event":"abandoned_cart","mobile":"09123456789","paid":"no","status":"FAILED","error":"لغو توسط کاربر"}',
    });
    expect(prismaMock.formSubmission.update).toHaveBeenCalledWith({
      where: { id: 'sub-ab-1' },
      data: {
        abandonedWebhookStatus: 'SENT',
        abandonedWebhookAttempts: 1,
        abandonedWebhookLastError: null,
      },
    });

    // Paid re-check: skip dispatch if same phone paid for same product before dispatch
    recordedInvocations.length = 0;
    axiosMock.mockReset();
    prismaMock.outboxEvent.findMany.mockResolvedValueOnce([
      {
        id: 'evt-ab-paid',
        payload: {
          submissionId: 'sub-ab-2',
          formId: 'form-1',
          productId: 'prod-1',
          phone: '09123456789',
          cutoffKey: '2026-12-30',
          windowStart: '2026-12-29T00:00:00.000Z',
          windowEnd: '2026-12-30T00:00:00.000Z',
        },
        attempts: 0,
      },
    ]);
    prismaMock.formSubmission.findUnique.mockResolvedValueOnce({
      id: 'sub-ab-2',
      createdAt: new Date('2026-12-29T14:00:00.000Z'),
      payload: { mobile: '09123456789', productId: 'prod-1' },
      payment: null,
      form: {
        ...baseForm,
        paymentEnabled: true,
        abandonedCartEnabled: true,
        abandonedWebhookUrl: 'https://crm.example.com/abandoned',
        abandonedWebhookMethod: 'POST',
        abandonedWebhookHeaders: {},
        abandonedWebhookBodyTemplate: null,
        formProducts: [],
      },
    });
    prismaMock.payment.findMany.mockResolvedValueOnce([
      {
        form: { otpField: 'mobile', body: [{ name: 'mobile', type: 'tel' }] },
        submission: { payload: { mobile: '+989123456789' } },
      },
    ]);

    await service.flushAbandonedWebhooks();
    await flushMicrotasks();

    expect(axiosMock).not.toHaveBeenCalled();
    expect(prismaMock.formSubmission.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-ab-2', abandonedWebhookStatus: 'PENDING' },
      data: { abandonedWebhookStatus: null },
    });
    expect(prismaMock.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: 'evt-ab-paid' },
      data: { status: 'SENT', attempts: { increment: 1 }, lastError: null },
    });
  });

  it('checks kind STANDARD when deduplicating payment webhooks and supports retrying ABANDONED_CART', async () => {
    prismaMock.outboxEvent.findMany.mockResolvedValueOnce([
      { id: 'evt-std', payload: { submissionId: 'sub-1' }, attempts: 0 },
    ]);
    prismaMock.formSubmission.findUnique.mockResolvedValueOnce({
      ...baseSubmission,
      form: { ...baseForm, webhookUrl: 'https://crm.example.com/orders' },
    });
    prismaMock.webhookInvocation.findFirst.mockResolvedValueOnce(null);
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: { ok: true },
      headers: { 'content-type': 'application/json' },
    });

    await service.flushPaymentWebhooks();
    for (let i = 0; i < 15; i++) await Promise.resolve();

    expect(prismaMock.webhookInvocation.findFirst).toHaveBeenCalledWith({
      where: {
        submissionId: 'sub-1',
        kind: 'STANDARD',
        success: true,
      },
      select: { id: true },
    });

    // Retry failed ABANDONED_CART webhook
    recordedInvocations.length = 0;
    prismaMock.formSubmission.findUnique.mockResolvedValueOnce({
      id: 'sub-ab-retry',
      createdAt: new Date('2026-12-29T14:00:00.000Z'),
      payload: { mobile: '09123456789', productId: 'prod-1' },
      webhookStatus: 'SENT',
      webhookAttempts: 0,
      abandonedWebhookStatus: 'FAILED',
      abandonedWebhookAttempts: 3,
      payment: {
        ...baseSubmission.payment,
        status: 'FAILED',
        refId: null,
        errorMessage: 'timeout',
        verifiedAt: null,
        settledAt: null,
      },
      form: {
        ...baseForm,
        paymentEnabled: true,
        abandonedCartEnabled: true,
        abandonedWebhookUrl: 'https://crm.example.com/abandoned',
        abandonedWebhookMethod: 'POST',
        abandonedWebhookHeaders: { 'Content-Type': 'application/json' },
        abandonedWebhookBodyTemplate: null,
        formProducts: [],
      },
    });
    axiosMock.mockResolvedValueOnce({
      status: 200,
      data: { recovered: true },
      headers: { 'content-type': 'application/json' },
    });

    const retryRes = await service.retryFailedWebhook(
      'sub-ab-retry',
      'ABANDONED_CART',
    );
    expect(retryRes).toEqual({ success: true });
    expect(recordedInvocations).toHaveLength(1);
    expect(recordedInvocations[0].kind).toBe('ABANDONED_CART');
    const body = JSON.parse(String(recordedInvocations[0].requestBody)) as {
      event: string;
      payment: { paid: boolean; status: string };
    };
    expect(body.event).toBe('abandoned_cart');
    expect(body.payment.paid).toBe(false);
    expect(body.payment.status).toBe('FAILED');
    expect(prismaMock.formSubmission.update).toHaveBeenCalledWith({
      where: { id: 'sub-ab-retry' },
      data: {
        abandonedWebhookStatus: 'SENT',
        abandonedWebhookLastError: null,
      },
    });
  });
});
