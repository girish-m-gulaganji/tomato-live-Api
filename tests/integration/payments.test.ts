import { randomUUID } from "node:crypto";
import { OrderStatus, PaymentStatus, Prisma, UserRole } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app";
import { prisma } from "../../src/config/database";
import { env } from "../../src/config/env";
import { signAccessToken } from "../../src/utils/jwt";
import { generateWebhookSignatureHeader } from "../../src/utils/webhook-signature";

const runPrefix = `paytest-${randomUUID().slice(0, 8)}`;
const createdUserIds: string[] = [];
const createdRestaurantIds: string[] = [];
const createdOrderIds: string[] = [];
const createdEventIds: string[] = [];

async function createUser(role: UserRole, label: string) {
  const user = await prisma.user.create({
    data: {
      name: `Pay ${label}`,
      email: `${runPrefix}-${label}-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: "$2a$10$testhashplaceholderfortestingonly000000000000000000",
      role
    }
  });
  createdUserIds.push(user.id);
  return { id: user.id, token: signAccessToken({ userId: user.id, role }) };
}

async function createOrder(
  customerToken: string,
  restaurantId: string,
  keySuffix: string,
  items = [
    { name: "Tomato Rice", quantity: 2, unitPrice: 120 },
    { name: "Curd Rice", quantity: 1, unitPrice: 80 }
  ]
) {
  const res = await request(app)
    .post("/api/orders")
    .set("Authorization", `Bearer ${customerToken}`)
    .set("Idempotency-Key", `${runPrefix}-${keySuffix}`)
    .send({ restaurantId, items });

  expect(res.status).toBe(201);
  createdOrderIds.push(res.body.data.id);
  return res.body.data as { id: string; total: string; status: OrderStatus };
}

function postSignedWebhook(
  rawBody: string,
  signatureHeader?: string
) {
  const req = request(app)
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json");

  if (signatureHeader !== undefined) {
    req.set("X-Signature", signatureHeader);
  }

  return req.send(rawBody);
}

describe("Phase 8: Payment Webhook, HMAC & Idempotency (live PostgreSQL)", () => {
  let customer: { id: string; token: string };
  let restOwner: { id: string; token: string };
  let restaurant: { id: string };

  beforeAll(async () => {
    await prisma.$connect();
    customer = await createUser(UserRole.CUSTOMER, "cust");
    restOwner = await createUser(UserRole.RESTAURANT, "rest");
    restaurant = await prisma.restaurant.create({
      data: {
        name: "Payment Kitchen",
        latitude: new Prisma.Decimal("12.971600"),
        longitude: new Prisma.Decimal("77.594600"),
        isActive: true,
        userId: restOwner.id
      }
    });
    createdRestaurantIds.push(restaurant.id);
  });

  afterAll(async () => {
    if (createdEventIds.length > 0) {
      await prisma.webhookEvent.deleteMany({ where: { eventId: { in: createdEventIds } } });
    }
    if (createdOrderIds.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: createdOrderIds } } });
      await prisma.payment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdRestaurantIds.length > 0) {
      await prisma.restaurant.deleteMany({ where: { id: { in: createdRestaurantIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it("processes a valid signed webhook, stores SUCCEEDED payment, keeps order PLACED, and enables restaurant acceptance", async () => {
    const order = await createOrder(customer.token, restaurant.id, "valid-pay");
    expect(order.total).toBe("320.00");

    // Unpaid order cannot be accepted (409)
    const unpaidAccept = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set("Authorization", `Bearer ${restOwner.token}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(unpaidAccept.status).toBe(409);

    const eventId = `${runPrefix}-evt-valid`;
    createdEventIds.push(eventId);
    const rawBody = JSON.stringify({
      id: eventId,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: 320 }
    });
    const sig = generateWebhookSignatureHeader(rawBody, env.PAYMENT_WEBHOOK_SECRET);

    const webhookRes = await postSignedWebhook(rawBody, sig);
    expect(webhookRes.status).toBe(200);
    expect(webhookRes.body.success).toBe(true);
    expect(webhookRes.body.data.paymentStatus).toBe(PaymentStatus.SUCCEEDED);
    expect(webhookRes.body.data.amount).toBe("320.00");
    expect(webhookRes.body.data.duplicate).toBe(false);

    // Order must remain PLACED (payment success never auto-accepts)
    const dbOrder = await prisma.order.findUnique({ where: { id: order.id } });
    expect(dbOrder?.status).toBe(OrderStatus.PLACED);

    const payments = await prisma.payment.findMany({ where: { orderId: order.id } });
    expect(payments).toHaveLength(1);
    expect(payments[0].status).toBe(PaymentStatus.SUCCEEDED);

    // Paid order CAN now be accepted by the restaurant
    const paidAccept = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set("Authorization", `Bearer ${restOwner.token}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(paidAccept.status).toBe(200);
    expect(paidAccept.body.data.status).toBe(OrderStatus.ACCEPTED);
  });

  it("rejects missing signature, invalid signature, modified body, and expired timestamp with 401", async () => {
    const order = await createOrder(customer.token, restaurant.id, "sig-checks");
    const eventId = `${runPrefix}-evt-sig`;
    const rawBody = JSON.stringify({
      id: eventId,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: 320 }
    });

    // Missing
    expect((await postSignedWebhook(rawBody)).status).toBe(401);

    // Invalid signature (wrong secret)
    const wrongSig = generateWebhookSignatureHeader(rawBody, "wrong-secret-value");
    expect((await postSignedWebhook(rawBody, wrongSig)).status).toBe(401);

    // Modified body (extra whitespace changes exact raw bytes)
    const validSig = generateWebhookSignatureHeader(rawBody, env.PAYMENT_WEBHOOK_SECRET);
    const modifiedBody = rawBody.replace("320", "320.0");
    expect((await postSignedWebhook(modifiedBody, validSig)).status).toBe(401);

    // Expired timestamp (older than tolerance window)
    const staleTs = Math.floor(Date.now() / 1000) - (env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS + 60);
    const staleSig = generateWebhookSignatureHeader(rawBody, env.PAYMENT_WEBHOOK_SECRET, staleTs);
    expect((await postSignedWebhook(rawBody, staleSig)).status).toBe(401);
  });

  it("rejects nonexistent order ID (404) and incorrect amount (400)", async () => {
    const order = await createOrder(customer.token, restaurant.id, "amount-check");

    const missingOrderBody = JSON.stringify({
      id: `${runPrefix}-evt-missing`,
      type: "payment.succeeded",
      data: { order_id: randomUUID(), amount: 320 }
    });
    const missingSig = generateWebhookSignatureHeader(missingOrderBody, env.PAYMENT_WEBHOOK_SECRET);
    expect((await postSignedWebhook(missingOrderBody, missingSig)).status).toBe(404);

    const wrongAmountBody = JSON.stringify({
      id: `${runPrefix}-evt-wrong-amt`,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: 100 }
    });
    const wrongAmtSig = generateWebhookSignatureHeader(wrongAmountBody, env.PAYMENT_WEBHOOK_SECRET);
    const wrongAmtRes = await postSignedWebhook(wrongAmountBody, wrongAmtSig);
    expect(wrongAmtRes.status).toBe(400);
    expect(wrongAmtRes.body.error.code).toBe("BAD_REQUEST");
  });

  it("handles duplicate, concurrent duplicate, and conflicting webhook events safely", async () => {
    const order = await createOrder(customer.token, restaurant.id, "idem-check");
    const eventId = `${runPrefix}-evt-idem`;
    createdEventIds.push(eventId);

    const rawBody = JSON.stringify({
      id: eventId,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: 320 }
    });
    const sig = generateWebhookSignatureHeader(rawBody, env.PAYMENT_WEBHOOK_SECRET);

    // Concurrent duplicate deliveries
    const [resA, resB] = await Promise.all([
      postSignedWebhook(rawBody, sig),
      postSignedWebhook(rawBody, sig)
    ]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect([resA.body.data.duplicate, resB.body.data.duplicate].sort()).toEqual([false, true]);

    // Sequential replay returns 200 duplicate:true
    const replay = await postSignedWebhook(rawBody, sig);
    expect(replay.status).toBe(200);
    expect(replay.body.data.duplicate).toBe(true);

    // Only ONE payment row created
    expect(await prisma.payment.count({ where: { orderId: order.id } })).toBe(1);

    // Conflicting payload using same event ID returns 409
    const conflictingBody = JSON.stringify({
      id: eventId,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: 999 }
    });
    const conflictingSig = generateWebhookSignatureHeader(
      conflictingBody,
      env.PAYMENT_WEBHOOK_SECRET
    );
    const conflictRes = await postSignedWebhook(conflictingBody, conflictingSig);
    expect(conflictRes.status).toBe(409);
  });

  it("prevents accepting or paying a cancelled order", async () => {
    const order = await createOrder(customer.token, restaurant.id, "cancelled-check");

    const cancelRes = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set("Authorization", `Bearer ${customer.token}`)
      .send({ status: OrderStatus.CANCELLED });
    expect(cancelRes.status).toBe(200);

    const payCancelledBody = JSON.stringify({
      id: `${runPrefix}-evt-cancelled`,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: 320 }
    });
    const sig = generateWebhookSignatureHeader(payCancelledBody, env.PAYMENT_WEBHOOK_SECRET);
    const payRes = await postSignedWebhook(payCancelledBody, sig);
    expect(payRes.status).toBe(409);

    const acceptCancelled = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set("Authorization", `Bearer ${restOwner.token}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(acceptCancelled.status).toBe(409);
  });
});
