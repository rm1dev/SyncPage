import axios, { AxiosError, AxiosHeaders, AxiosResponse } from 'axios';
import { PrismaService } from '../../common/prisma/prisma.service';
import { PaypingService } from './payping.service';

function makeAxiosError(
  message: string,
  status?: number,
  data?: unknown,
): AxiosError {
  const response =
    status !== undefined
      ? ({
          status,
          data,
          statusText: String(status),
          headers: {},
          config: { headers: new AxiosHeaders() },
        } as AxiosResponse)
      : undefined;

  return new AxiosError(
    message,
    status !== undefined ? 'ERR_BAD_RESPONSE' : 'ECONNABORTED',
    undefined,
    undefined,
    response,
  );
}

describe('PaypingService', () => {
  let service: PaypingService;
  let prismaMock: {
    systemSetting: { findUnique: jest.Mock; upsert: jest.Mock };
    outboxEvent: { create: jest.Mock };
  };

  beforeEach(() => {
    prismaMock = {
      systemSetting: {
        findUnique: jest.fn().mockResolvedValue({
          key: 'PAYPING_API_TOKEN',
          value: 'test-token',
        }),
        upsert: jest.fn(),
      },
      outboxEvent: {
        create: jest.fn(),
      },
    };
    service = new PaypingService(prismaMock as unknown as PrismaService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns verified payload on 200 OK', async () => {
    jest.spyOn(axios, 'post').mockResolvedValue({
      status: 200,
      data: {
        amount: 250000,
        clientRefId: 'pay-1',
        paymentRefId: 2168142160,
        cardNumber: '603799******1234',
        cardHashPan: 'hash-pan',
      },
    });

    const result = await service.verifyPayment('2168142160', 'code-1', 250000);

    expect(result).toEqual({
      success: true,
      amount: 250000,
      clientRefId: 'pay-1',
      paymentRefId: 2168142160,
      cardNumber: '603799******1234',
      cardHashPan: 'hash-pan',
    });
  });

  it('marks HTTP 202 response as retryable failure', async () => {
    jest.spyOn(axios, 'post').mockResolvedValue({
      status: 202,
      data: null,
    });

    const result = await service.verifyPayment('2168142160', 'code-1', 250000);

    expect(result.success).toBe(false);
    expect(result.retryable).toBe(true);
  });

  it('marks HTTP 502 and network timeouts as retryable failures', async () => {
    const postSpy = jest
      .spyOn(axios, 'post')
      .mockRejectedValueOnce(makeAxiosError('Bad Gateway', 502, 'Bad Gateway'))
      .mockRejectedValueOnce(makeAxiosError('timeout of 15000ms exceeded'));

    const res502 = await service.verifyPayment('2168142160', 'code-1', 250000);
    const resNetwork = await service.verifyPayment(
      '2168142160',
      'code-1',
      250000,
    );

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(res502.success).toBe(false);
    expect(res502.retryable).toBe(true);
    expect(resNetwork.success).toBe(false);
    expect(resNetwork.retryable).toBe(true);
  });

  it('marks HTTP 400 rejection as non-retryable failure', async () => {
    jest.spyOn(axios, 'post').mockRejectedValue(
      makeAxiosError('Bad Request', 400, {
        title: 'ValidationException',
      }),
    );

    const result = await service.verifyPayment('2168142160', 'code-1', 250000);

    expect(result.success).toBe(false);
    expect(result.retryable).toBe(false);
  });

  it('treats 409 with metaData.code 110 as already verified for both PascalCase and camelCase payloads', async () => {
    jest
      .spyOn(axios, 'post')
      .mockRejectedValueOnce(
        makeAxiosError('Conflict', 409, {
          metaData: {
            code: 110,
            message: {
              Amount: 250000,
              CardNumber: '603799******1234',
              CardHashPan: 'hash-1',
              ClientRefId: 'pay-1',
              PaymentRefId: 2168142160,
            },
          },
        }),
      )
      .mockRejectedValueOnce(
        makeAxiosError('Conflict', 409, {
          metaData: {
            code: 110,
            message: {
              amount: '250000',
              cardNumber: '603799******5678',
              cardHashPan: 'hash-2',
              clientRefId: 'pay-2',
              paymentRefId: '2168142161',
            },
          },
        }),
      );

    const pascalResult = await service.verifyPayment(
      '2168142160',
      'code-1',
      250000,
    );
    const camelResult = await service.verifyPayment(
      '2168142161',
      'code-2',
      250000,
    );

    expect(pascalResult).toEqual({
      success: true,
      alreadyVerified: true,
      amount: 250000,
      clientRefId: 'pay-1',
      paymentRefId: 2168142160,
      cardNumber: '603799******1234',
      cardHashPan: 'hash-1',
    });
    expect(camelResult).toEqual({
      success: true,
      alreadyVerified: true,
      amount: 250000,
      clientRefId: 'pay-2',
      paymentRefId: 2168142161,
      cardNumber: '603799******5678',
      cardHashPan: 'hash-2',
    });
  });

  it('does not treat 409 with non-110 code or missing fields as verified', async () => {
    jest
      .spyOn(axios, 'post')
      .mockRejectedValueOnce(
        makeAxiosError('Conflict', 409, {
          metaData: {
            code: 111,
            message: {
              Amount: 250000,
              ClientRefId: 'pay-1',
              PaymentRefId: 2168142160,
            },
          },
        }),
      )
      .mockRejectedValueOnce(
        makeAxiosError('Conflict', 409, {
          metaData: {
            code: 110,
            message: {
              Amount: 250000,
            },
          },
        }),
      );

    const non110 = await service.verifyPayment('2168142160', 'code-1', 250000);
    const incomplete110 = await service.verifyPayment(
      '2168142160',
      'code-1',
      250000,
    );

    expect(non110.success).toBe(false);
    expect(non110.retryable).toBe(false);
    expect(incomplete110.success).toBe(false);
    expect(incomplete110.retryable).toBe(false);
  });
});
