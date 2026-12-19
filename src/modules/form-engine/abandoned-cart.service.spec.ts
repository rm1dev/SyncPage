import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  AbandonedCartService,
  LAST_CUTOFF_SETTING_KEY,
} from './abandoned-cart.service';
import { WebhookService } from './webhook.service';

describe('AbandonedCartService', () => {
  const createConfig = () =>
    ({
      get: (key: string) => {
        if (key === 'abandonedCartTimezone') return 'Asia/Tehran';
        if (key === 'abandonedCartCutoffTime') return '03:30';
        if (key === 'abandonedCartGraceMs') return 30_000;
        return undefined;
      },
    }) as unknown as ConfigService;

  it('initializes cursor on first boot without enqueueing historical submissions', async () => {
    const settings = new Map<string, string>();
    const prismaMock = {
      systemSetting: {
        findUnique: jest
          .fn()
          .mockImplementation(({ where }: { where: { key: string } }) =>
            Promise.resolve(
              settings.has(where.key)
                ? { key: where.key, value: settings.get(where.key)! }
                : null,
            ),
          ),
        upsert: jest
          .fn()
          .mockImplementation(
            ({ create }: { create: { key: string; value: string } }) => {
              settings.set(create.key, create.value);
              return Promise.resolve(create);
            },
          ),
      },
      $transaction: jest.fn(),
    };
    const webhookMock = {
      enqueueAbandonedWebhook: jest.fn(),
      triggerAbandonedWebhookFlush: jest.fn(),
    };

    const service = new AbandonedCartService(
      prismaMock as unknown as PrismaService,
      createConfig(),
      webhookMock as unknown as WebhookService,
    );

    const res = await service.tick(new Date('2026-12-30T00:05:00.000Z')); // 03:35 Tehran
    expect(res).toEqual({ processed: [] });
    expect(settings.get(LAST_CUTOFF_SETTING_KEY)).toBe('2026-12-30');
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('skips phones that paid for the same product and deduplicates multiple attempts picking the richest payload', async () => {
    const settings = new Map<string, string>([
      [LAST_CUTOFF_SETTING_KEY, '2026-12-29'],
    ]);
    const enqueued: Array<Record<string, unknown>> = [];
    const updatedSubmissions: Array<Record<string, unknown>> = [];

    const baseForm = {
      id: 'form-1',
      otpField: 'mobile',
      body: [
        { name: 'mobile', type: 'tel' },
        { name: 'fname', type: 'text' },
      ],
      abandonedWebhookUrl: 'https://crm.example.com/abandoned',
      formProducts: [{ productId: 'prod-1' }],
    };

    const txMock = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
      systemSetting: {
        findUnique: jest
          .fn()
          .mockImplementation(({ where }: { where: { key: string } }) =>
            Promise.resolve(
              settings.has(where.key)
                ? { key: where.key, value: settings.get(where.key)! }
                : null,
            ),
          ),
        upsert: jest
          .fn()
          .mockImplementation(
            ({
              where,
              create,
              update,
            }: {
              where: { key: string };
              create: { key: string; value: string };
              update: { value: string };
            }) => {
              settings.set(where.key, update.value ?? create.value);
              return Promise.resolve({ key: where.key, value: update.value });
            },
          ),
      },
      form: {
        findMany: jest.fn().mockResolvedValue([{ id: 'form-1' }]),
      },
      formSubmission: {
        findMany: jest.fn().mockResolvedValue([
          // Paid user (+98 variant paid in another form) -> MUST be skipped
          {
            id: 'sub-paid-attempt',
            formId: 'form-1',
            createdAt: new Date('2026-12-29T14:00:00.000Z'), // 8 Dey 17:30 Tehran
            payload: { mobile: '09121111111', productId: 'prod-1' },
            form: baseForm,
            payment: { id: 'pay-1', productId: 'prod-1', status: 'FAILED' },
          },
          // Unpaid user attempt 1 (sparse /orders draft)
          {
            id: 'sub-draft',
            formId: 'form-1',
            createdAt: new Date('2026-12-29T14:00:00.000Z'), // 8 Dey 17:30 Tehran
            payload: { mobile: '۰۹۱۲۲۲۲۲۲۲۲', productId: 'prod-1' },
            form: baseForm,
            payment: { id: 'pay-2', productId: 'prod-1', status: 'PENDING' },
          },
          // Unpaid user attempt 2 (richer payload at 9 Dey 02:00 Tehran) -> MUST win
          {
            id: 'sub-rich',
            formId: 'form-1',
            createdAt: new Date('2026-12-29T22:30:00.000Z'), // 9 Dey 02:00 Tehran
            payload: {
              mobile: '+989122222222',
              fname: 'Sara',
              productId: 'prod-1',
            },
            form: baseForm,
            payment: { id: 'pay-3', productId: 'prod-1', status: 'FAILED' },
          },
          // Different product for same phone that paid prod-1 -> STILL abandoned for prod-2
          {
            id: 'sub-other-prod',
            formId: 'form-1',
            createdAt: new Date('2026-12-29T23:00:00.000Z'),
            payload: { mobile: '09121111111', productId: 'prod-2' },
            form: baseForm,
            payment: null, // e.g., OTP-unverified submission
          },
        ]),
        updateMany: jest.fn().mockImplementation((args) => {
          updatedSubmissions.push(args as Record<string, unknown>);
          return Promise.resolve({ count: 1 });
        }),
      },
      payment: {
        findMany: jest.fn().mockResolvedValue([
          {
            productId: 'prod-1',
            form: {
              otpField: 'mobile',
              body: [{ name: 'mobile', type: 'tel' }],
            },
            submission: { payload: { mobile: '+989121111111' } },
          },
        ]),
      },
    };

    const prismaMock = {
      systemSetting: txMock.systemSetting,
      $transaction: jest
        .fn()
        .mockImplementation((cb: (tx: typeof txMock) => Promise<unknown>) =>
          cb(txMock),
        ),
    };
    const webhookMock = {
      enqueueAbandonedWebhook: jest
        .fn()
        .mockImplementation((_tx, params: Record<string, unknown>) => {
          enqueued.push(params);
          return Promise.resolve();
        }),
      triggerAbandonedWebhookFlush: jest.fn(),
    };

    const service = new AbandonedCartService(
      prismaMock as unknown as PrismaService,
      createConfig(),
      webhookMock as unknown as WebhookService,
    );

    const res = await service.tick(new Date('2026-12-30T00:02:00.000Z')); // 9 Dey 03:32 Tehran
    expect(res).toEqual({ processed: ['2026-12-30'] });
    expect(enqueued).toHaveLength(2);
    expect(enqueued).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          submissionId: 'sub-rich',
          productId: 'prod-1',
          phone: '09122222222',
          cutoffKey: '2026-12-30',
        }),
        expect.objectContaining({
          submissionId: 'sub-other-prod',
          productId: 'prod-2',
          phone: '09121111111',
          cutoffKey: '2026-12-30',
        }),
      ]),
    );
    expect(webhookMock.triggerAbandonedWebhookFlush).toHaveBeenCalledTimes(1);
    expect(updatedSubmissions).toHaveLength(2);
    expect(settings.get(LAST_CUTOFF_SETTING_KEY)).toBe('2026-12-30');
  });
});
