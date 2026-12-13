import { FormSubmission, Payment, Prisma } from '@prisma/client';
import { FormSubmissionSyncPayload } from './sync.types';

export function enqueueSubmissionSync(
  tx: Prisma.TransactionClient,
  submission: FormSubmission,
  formKey: string,
  edgeNodeId: string | null,
  payment?: Payment,
) {
  const { id, syncVersion } = submission;
  const payload: FormSubmissionSyncPayload = {
    idempotencyKey: `submission:${id}:v:${syncVersion}`,
    submissionId: id,
    formKey,
    edgeNodeId: edgeNodeId || undefined,
    payload: submission.payload as Record<string, unknown>,
    otpStatus: (submission.otpStatus ||
      'NOT_REQUIRED') as FormSubmissionSyncPayload['otpStatus'],
    syncVersion,
    createdAt: submission.createdAt.toISOString(),
    verifiedAt: submission.verifiedAt?.toISOString() ?? null,
    ...(payment && {
      payment: {
        id: payment.id,
        productId: payment.productId,
        quantity: payment.quantity,
        unitPrice: payment.unitPrice,
        unitSpecialPrice: payment.unitSpecialPrice,
        amount: payment.amount,
        status: payment.status,
        payCode: payment.payCode,
        refId: payment.refId,
        clientRefId: payment.clientRefId,
        cardNumber: payment.cardNumber,
        cardHashPan: payment.cardHashPan,
        errorMessage: payment.errorMessage,
        verifiedAt: payment.verifiedAt?.toISOString() ?? null,
        settledAt: payment.settledAt?.toISOString() ?? null,
      },
    }),
  };
  return tx.outboxEvent.create({
    data: {
      eventType: 'form.submission.sync',
      idempotencyKey: payload.idempotencyKey,
      payload: payload as unknown as Prisma.InputJsonValue,
    },
  });
}
