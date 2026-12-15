import { ConfigService } from '@nestjs/config';
import { PaymentStatus } from '@prisma/client';
import { Response } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PaymentSettlementService } from './payment-settlement.service';
import { PaymentVerifyController } from './payment-verify.controller';

function makeController(paymentRow: Record<string, unknown>) {
  const prismaMock = {
    form: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'form-1',
        slug: 'landing-slug',
      }),
    },
    payment: {
      findFirst: jest.fn().mockResolvedValue(paymentRow),
    },
  };

  const settlementMock = {
    receiveCallback: jest.fn(),
  };

  const configMock = {
    get: jest.fn().mockReturnValue('./nonexistent_static_pages_for_test'),
  };

  const controller = new PaymentVerifyController(
    prismaMock as unknown as PrismaService,
    settlementMock as unknown as PaymentSettlementService,
    configMock as unknown as ConfigService,
  );

  return { controller, settlementMock };
}

function makeResponseMock() {
  let html = '';
  const res = {
    setHeader: jest.fn(),
    send: jest.fn().mockImplementation((body: string) => {
      html = body;
      return res;
    }),
  };
  return {
    res: res as unknown as Response,
    getHtml: () => html,
  };
}

describe('PaymentVerifyController', () => {
  const basePayment = {
    id: 'pay-1',
    formId: 'form-1',
    amount: 250000,
    quantity: 1,
    invoiceNumber: 42,
    status: PaymentStatus.PENDING,
    payCode: 'pay-code-1',
    refId: null,
    cardNumber: null,
    errorMessage: null,
    verifiedAt: null,
    settledAt: null,
    nextVerificationAt: null,
    product: { title: 'پکیج آموزشی' },
  };

  it('renders sp-payment-success with refId 2168142160 on successful PayPing POST callback', async () => {
    const { controller, settlementMock } = makeController(basePayment);
    const settledAt = new Date('2026-12-15T12:00:00.000Z');
    settlementMock.receiveCallback.mockResolvedValue({
      ...basePayment,
      status: PaymentStatus.COMPLETED,
      refId: '2168142160',
      cardNumber: '603799******1234',
      verifiedAt: settledAt,
      settledAt,
      nextVerificationAt: null,
    });
    const { res, getHtml } = makeResponseMock();

    await controller.handleVerifyPost(
      'landing-slug',
      {},
      {
        status: '1',
        data: JSON.stringify({
          clientRefId: 'pay-1',
          paymentCode: 'pay-code-1',
          paymentRefId: 2168142160,
          amount: 250000,
        }),
      },
      res,
    );

    const html = getHtml();
    expect(settlementMock.receiveCallback).toHaveBeenCalledWith(
      'pay-1',
      'pay-code-1',
      '2168142160',
    );
    expect(html).toContain('sp-payment-success');
    expect(html).toContain('پرداخت با موفقیت انجام شد');
    expect(html).toContain('2168142160');
    expect(html).not.toContain('sp-payment-pending');
  });

  it('renders sp-payment-failed on failed callback (status=0)', async () => {
    const { controller, settlementMock } = makeController(basePayment);
    settlementMock.receiveCallback.mockResolvedValue({
      ...basePayment,
      status: PaymentStatus.FAILED,
      errorMessage: 'پرداخت در درگاه موفق نبوده است.',
      nextVerificationAt: null,
    });
    const { res, getHtml } = makeResponseMock();

    await controller.handleVerifyPost(
      'landing-slug',
      {},
      {
        status: '0',
        data: JSON.stringify({
          clientRefId: 'pay-1',
          paymentCode: 'pay-code-1',
        }),
      },
      res,
    );

    const html = getHtml();
    expect(settlementMock.receiveCallback).toHaveBeenCalledWith(
      'pay-1',
      'pay-code-1',
      null,
    );
    expect(html).toContain('sp-payment-failed');
    expect(html).toContain('پرداخت ناموفق بود');
    expect(html).not.toContain('sp-payment-pending');
  });

  it('renders sp-payment-pending when transaction genuinely remains PENDING', async () => {
    const { controller, settlementMock } = makeController(basePayment);
    settlementMock.receiveCallback.mockResolvedValue({
      ...basePayment,
      status: PaymentStatus.PENDING,
      refId: '2168142160',
      nextVerificationAt: new Date('2026-12-15T12:00:15.000Z'),
    });
    const { res, getHtml } = makeResponseMock();

    await controller.handleVerifyPost(
      'landing-slug',
      {},
      {
        status: '1',
        data: JSON.stringify({
          clientRefId: 'pay-1',
          paymentCode: 'pay-code-1',
          paymentRefId: 2168142160,
          amount: 250000,
        }),
      },
      res,
    );

    const html = getHtml();
    expect(html).toContain('sp-payment-pending');
    expect(html).toContain('پرداخت در حال بررسی است');
    expect(html).toContain('2168142160');
    expect(html).toContain('href="/landing-slug/"');
  });
});
