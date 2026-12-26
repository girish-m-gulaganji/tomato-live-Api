import { createHash } from "node:crypto";
import { OrderStatus, PaymentStatus, Prisma } from "@prisma/client";
import { prisma } from "../../config/database";
import { env } from "../../config/env";
import { ApiError } from "../../utils/api-error";
import { verifyWebhookSignature } from "../../utils/webhook-signature";
import { recordSucceededPayment } from "./payment.service";
import { paymentWebhookSchema, type PaymentWebhookPayload } from "./payment.validation";

export interface ProcessPaymentWebhookResult {
  eventId: string;
  orderId: string;
  paymentStatus: PaymentStatus;
  amount: string;
  duplicate: boolean;
}

export function computeWebhookPayloadHash(payload: PaymentWebhookPayload): string {
  const canonical = {
    id: payload.id,
    type: payload.type,
    data: {
      order_id: payload.data.order_id,
      amount: new Prisma.Decimal(payload.data.amount).toFixed(2)
    }
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function resolveExistingWebhookEvent(
  existing: { eventId: string; payloadHash: string | null },
  expectedHash: string,
  payload: PaymentWebhookPayload
): ProcessPaymentWebhookResult {
  if (!existing.payloadHash || existing.payloadHash !== expectedHash) {
    throw ApiError.conflict(
      "Webhook event ID was already processed with a different payload"
    );
  }

  return {
    eventId: existing.eventId,
    orderId: payload.data.order_id,
    paymentStatus: PaymentStatus.SUCCEEDED,
    amount: new Prisma.Decimal(payload.data.amount).toFixed(2),
    duplicate: true
  };
}

export async function processPaymentWebhook(
  rawBody: string,
  signatureHeader: string | undefined,
  options?: {
    secret?: string;
    toleranceSeconds?: number;
    nowSeconds?: number;
  }
): Promise<ProcessPaymentWebhookResult> {
  // 1. Verify HMAC-SHA256 signature against exact raw request bytes first.
  verifyWebhookSignature(
    rawBody,
    signatureHeader,
    options?.secret ?? env.PAYMENT_WEBHOOK_SECRET,
    {
      toleranceSeconds: options?.toleranceSeconds ?? env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
      nowSeconds: options?.nowSeconds
    }
  );

  // 2. Parse JSON & validate strictly with Zod.
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    throw ApiError.validationError("Invalid JSON webhook payload");
  }

  const payload = paymentWebhookSchema.parse(parsedJson);
  const payloadHash = computeWebhookPayloadHash(payload);
  const amountDecimal = new Prisma.Decimal(payload.data.amount).toDecimalPlaces(2);
  const now = new Date();

  try {
    return await prisma.$transaction(async (tx) => {
      // Check duplicate webhook event first.
      const existingEvent = await tx.webhookEvent.findUnique({
        where: { eventId: payload.id },
        select: { eventId: true, payloadHash: true }
      });

      if (existingEvent) {
        return resolveExistingWebhookEvent(existingEvent, payloadHash, payload);
      }

      // Lock order row to serialize concurrent payment webhook deliveries.
      const lockedOrders = await tx.$queryRaw<
        Array<{ id: string; status: OrderStatus; total: Prisma.Decimal }>
      >`
        SELECT id, status, total
        FROM orders
        WHERE id = ${payload.data.order_id}::uuid
        FOR UPDATE
      `;
      const order = lockedOrders[0];

      if (!order) {
        throw ApiError.notFound("Order not found");
      }

      const storedTotal = new Prisma.Decimal(order.total.toString()).toDecimalPlaces(2);
      if (!amountDecimal.equals(storedTotal)) {
        throw ApiError.badRequest(
          "Payment amount does not match order total",
          [
            {
              field: "data.amount",
              message: `Expected ${storedTotal.toFixed(2)}, received ${amountDecimal.toFixed(2)}`
            }
          ]
        );
      }

      if (order.status === OrderStatus.CANCELLED) {
        throw ApiError.conflict("Cannot record payment for a cancelled order");
      }

      const existingSucceededPayment = await tx.payment.findFirst({
        where: {
          orderId: order.id,
          status: PaymentStatus.SUCCEEDED
        },
        select: { id: true, providerEventId: true }
      });

      if (existingSucceededPayment) {
        throw ApiError.conflict("Order already has a succeeded payment");
      }

      const payment = await recordSucceededPayment(tx, {
        orderId: order.id,
        amount: amountDecimal,
        providerEventId: payload.id
      });

      await tx.webhookEvent.create({
        data: {
          eventId: payload.id,
          eventType: payload.type,
          payloadHash,
          processedAt: now
        }
      });

      // Payment success intentionally leaves order status as PLACED;
      // only the restaurant may explicitly transition it to ACCEPTED.
      return {
        eventId: payload.id,
        orderId: order.id,
        paymentStatus: payment.status,
        amount: payment.amount,
        duplicate: false
      };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const racedEvent = await prisma.webhookEvent.findUnique({
        where: { eventId: payload.id },
        select: { eventId: true, payloadHash: true }
      });

      if (racedEvent) {
        return resolveExistingWebhookEvent(racedEvent, payloadHash, payload);
      }

      throw ApiError.conflict("Conflicting payment webhook event");
    }

    throw error;
  }
}
