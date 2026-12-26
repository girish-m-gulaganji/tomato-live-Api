import { PaymentStatus, Prisma } from "@prisma/client";

export interface PaymentRecordSummary {
  id: string;
  orderId: string;
  amount: string;
  status: PaymentStatus;
  providerEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function recordSucceededPayment(
  tx: Prisma.TransactionClient,
  input: {
    orderId: string;
    amount: Prisma.Decimal;
    providerEventId: string;
  }
): Promise<PaymentRecordSummary> {
  const payment = await tx.payment.create({
    data: {
      orderId: input.orderId,
      amount: input.amount,
      status: PaymentStatus.SUCCEEDED,
      providerEventId: input.providerEventId
    },
    select: {
      id: true,
      orderId: true,
      amount: true,
      status: true,
      providerEventId: true,
      createdAt: true,
      updatedAt: true
    }
  });

  return {
    id: payment.id,
    orderId: payment.orderId,
    amount: payment.amount.toFixed(2),
    status: payment.status,
    providerEventId: payment.providerEventId,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt
  };
}
