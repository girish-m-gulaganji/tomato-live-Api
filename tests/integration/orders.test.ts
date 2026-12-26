import { randomUUID } from "node:crypto";
import { OrderStatus, PaymentStatus, Prisma, RiderAvailability, UserRole } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app";
import { prisma } from "../../src/config/database";
import { signAccessToken } from "../../src/utils/jwt";

const runPrefix = `ordtest-${randomUUID().slice(0, 8)}`;

interface TestFixture {
  customer1: { id: string; token: string };
  customer2: { id: string; token: string };
  restOwner1: { id: string; token: string };
  restOwner2: { id: string; token: string };
  restaurant1: { id: string };
  restaurant2: { id: string };
  inactiveRestaurant: { id: string };
  riderUser1: { id: string; token: string };
  riderUser2: { id: string; token: string };
  rider1: { id: string };
  rider2: { id: string };
  admin: { id: string; token: string };
}

let fixture: TestFixture;
const createdUserIds: string[] = [];
const createdRestaurantIds: string[] = [];
const createdRiderIds: string[] = [];
const createdOrderIds: string[] = [];

async function createUserWithToken(role: UserRole, label: string) {
  const user = await prisma.user.create({
    data: {
      name: `Test ${label}`,
      email: `${runPrefix}-${label}-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: "$2a$10$testhashplaceholderfortestingonly000000000000000000",
      role
    }
  });
  createdUserIds.push(user.id);
  return {
    id: user.id,
    token: signAccessToken({ userId: user.id, role })
  };
}

async function createOrderViaApi(
  token: string,
  restaurantId: string,
  idempotencyKey: string,
  items = [
    { name: "Tomato Rice", quantity: 2, unitPrice: 120 },
    { name: "Curd Rice", quantity: 1, unitPrice: 80 }
  ]
) {
  const res = await request(app)
    .post("/api/orders")
    .set("Authorization", `Bearer ${token}`)
    .set("Idempotency-Key", idempotencyKey)
    .send({ restaurantId, items });

  if (res.body?.data?.id && !createdOrderIds.includes(res.body.data.id)) {
    createdOrderIds.push(res.body.data.id);
  }
  return res;
}

describe("Phase 4: Orders API, Idempotency & State Machine (PostgreSQL)", () => {
  beforeAll(async () => {
    await prisma.$connect();

    const customer1 = await createUserWithToken(UserRole.CUSTOMER, "cust1");
    const customer2 = await createUserWithToken(UserRole.CUSTOMER, "cust2");
    const restOwner1 = await createUserWithToken(UserRole.RESTAURANT, "rest1");
    const restOwner2 = await createUserWithToken(UserRole.RESTAURANT, "rest2");
    const inactiveOwner = await createUserWithToken(UserRole.RESTAURANT, "rest-inactive");
    const riderUser1 = await createUserWithToken(UserRole.RIDER, "rider1");
    const riderUser2 = await createUserWithToken(UserRole.RIDER, "rider2");
    const admin = await createUserWithToken(UserRole.ADMIN, "admin");

    const restaurant1 = await prisma.restaurant.create({
      data: {
        name: "Test Rest 1",
        latitude: new Prisma.Decimal("12.971599"),
        longitude: new Prisma.Decimal("77.594566"),
        isActive: true,
        userId: restOwner1.id
      }
    });
    const restaurant2 = await prisma.restaurant.create({
      data: {
        name: "Test Rest 2",
        latitude: new Prisma.Decimal("12.935193"),
        longitude: new Prisma.Decimal("77.624481"),
        isActive: true,
        userId: restOwner2.id
      }
    });
    const inactiveRestaurant = await prisma.restaurant.create({
      data: {
        name: "Closed Rest",
        latitude: new Prisma.Decimal("12.950000"),
        longitude: new Prisma.Decimal("77.600000"),
        isActive: false,
        userId: inactiveOwner.id
      }
    });
    createdRestaurantIds.push(restaurant1.id, restaurant2.id, inactiveRestaurant.id);

    const rider1 = await prisma.rider.create({
      data: {
        userId: riderUser1.id,
        capacity: 3,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: new Prisma.Decimal("12.975000"),
        longitude: new Prisma.Decimal("77.590000")
      }
    });
    const rider2 = await prisma.rider.create({
      data: {
        userId: riderUser2.id,
        capacity: 3,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: new Prisma.Decimal("12.960000"),
        longitude: new Prisma.Decimal("77.610000")
      }
    });
    createdRiderIds.push(rider1.id, rider2.id);

    fixture = {
      customer1,
      customer2,
      restOwner1,
      restOwner2,
      restaurant1: { id: restaurant1.id },
      restaurant2: { id: restaurant2.id },
      inactiveRestaurant: { id: inactiveRestaurant.id },
      riderUser1,
      riderUser2,
      rider1: { id: rider1.id },
      rider2: { id: rider2.id },
      admin
    };
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.payment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdRiderIds.length > 0) {
      await prisma.riderLocationHistory.deleteMany({ where: { riderId: { in: createdRiderIds } } });
      await prisma.rider.deleteMany({ where: { id: { in: createdRiderIds } } });
    }
    if (createdRestaurantIds.length > 0) {
      await prisma.restaurant.deleteMany({ where: { id: { in: createdRestaurantIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  describe("Order creation", () => {
    it("creates an order with server-computed Decimal total, PLACED status, no rider, and initial history", async () => {
      const res = await createOrderViaApi(
        fixture.customer1.token,
        fixture.restaurant1.id,
        `${runPrefix}-create-ok`,
        [
          { name: "Tomato Rice", quantity: 2, unitPrice: 120.25 },
          { name: "Curd Rice", quantity: 1, unitPrice: 80.1 }
        ]
      );

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe(OrderStatus.PLACED);
      expect(res.body.data.total).toBe("320.60");
      expect(res.body.data.rider).toBeNull();
      expect(res.body.data.items).toHaveLength(2);
      expect(res.body.data.statusHistory).toHaveLength(1);
      expect(res.body.data.statusHistory[0].previousStatus).toBeNull();
      expect(res.body.data.statusHistory[0].newStatus).toBe(OrderStatus.PLACED);
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    });

    it("rejects missing authentication (401) and non-customer creators (403)", async () => {
      const unauth = await request(app)
        .post("/api/orders")
        .set("Idempotency-Key", `${runPrefix}-unauth`)
        .send({
          restaurantId: fixture.restaurant1.id,
          items: [{ name: "Dosa", quantity: 1, unitPrice: 50 }]
        });
      expect(unauth.status).toBe(401);

      const asRest = await createOrderViaApi(
        fixture.restOwner1.token,
        fixture.restaurant1.id,
        `${runPrefix}-as-rest`
      );
      expect(asRest.status).toBe(403);

      const asRider = await createOrderViaApi(
        fixture.riderUser1.token,
        fixture.restaurant1.id,
        `${runPrefix}-as-rider`
      );
      expect(asRider.status).toBe(403);
    });

    it("rejects missing Idempotency-Key, nonexistent/inactive restaurant, invalid quantity, and client-supplied total", async () => {
      const missingKey = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${fixture.customer1.token}`)
        .send({
          restaurantId: fixture.restaurant1.id,
          items: [{ name: "Dosa", quantity: 1, unitPrice: 50 }]
        });
      expect(missingKey.status).toBe(400);

      const badRest = await createOrderViaApi(
        fixture.customer1.token,
        randomUUID(),
        `${runPrefix}-bad-rest`
      );
      expect(badRest.status).toBe(404);

      const inactiveRest = await createOrderViaApi(
        fixture.customer1.token,
        fixture.inactiveRestaurant.id,
        `${runPrefix}-inactive-rest`
      );
      expect(inactiveRest.status).toBe(404);

      const badQty = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${fixture.customer1.token}`)
        .set("Idempotency-Key", `${runPrefix}-bad-qty`)
        .send({
          restaurantId: fixture.restaurant1.id,
          items: [{ name: "Dosa", quantity: 0, unitPrice: 50 }]
        });
      expect(badQty.status).toBe(400);

      const clientTotal = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${fixture.customer1.token}`)
        .set("Idempotency-Key", `${runPrefix}-client-total`)
        .send({
          restaurantId: fixture.restaurant1.id,
          total: 1,
          items: [{ name: "Dosa", quantity: 2, unitPrice: 50 }]
        });
      expect(clientTotal.status).toBe(400);
      expect(clientTotal.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("Idempotency", () => {
    it("returns 200 with original order on retry with same key and body", async () => {
      const key = `${runPrefix}-idem-replay`;
      const items = [{ name: "Idli", quantity: 3, unitPrice: 40 }];

      const first = await createOrderViaApi(fixture.customer1.token, fixture.restaurant1.id, key, items);
      const second = await createOrderViaApi(fixture.customer1.token, fixture.restaurant1.id, key, items);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.data.id).toBe(first.body.data.id);
      expect(second.body.data.total).toBe("120.00");
    });

    it("returns 409 when same customer reuses key with a different request body", async () => {
      const key = `${runPrefix}-idem-conflict`;
      const first = await createOrderViaApi(fixture.customer1.token, fixture.restaurant1.id, key, [
        { name: "Pongal", quantity: 1, unitPrice: 90 }
      ]);
      expect(first.status).toBe(201);

      const conflict = await createOrderViaApi(fixture.customer1.token, fixture.restaurant1.id, key, [
        { name: "Pongal", quantity: 2, unitPrice: 90 }
      ]);
      expect(conflict.status).toBe(409);
      expect(conflict.body.error.code).toBe("CONFLICT");
    });

    it("creates only one order when two concurrent requests share the same key", async () => {
      const key = `${runPrefix}-idem-concurrent`;
      const items = [{ name: "Biryani", quantity: 1, unitPrice: 250 }];

      const [resA, resB] = await Promise.all([
        createOrderViaApi(fixture.customer1.token, fixture.restaurant1.id, key, items),
        createOrderViaApi(fixture.customer1.token, fixture.restaurant1.id, key, items)
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([200, 201]);
      expect(resA.body.data.id).toBe(resB.body.data.id);

      const count = await prisma.order.count({
        where: { customerId: fixture.customer1.id, idempotencyKey: key }
      });
      expect(count).toBe(1);
    });
  });

  describe("State machine & authorization", () => {
    it("prevents accepting an unpaid order and allows full valid lifecycle with history", async () => {
      const created = await createOrderViaApi(
        fixture.customer1.token,
        fixture.restaurant1.id,
        `${runPrefix}-lifecycle`
      );
      const orderId: string = created.body.data.id;

      // Restaurant cannot accept unpaid order
      const unpaidAccept = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.restOwner1.token}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(unpaidAccept.status).toBe(409);

      // Customer cannot set restaurant/rider statuses
      const custAccept = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.customer1.token}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(custAccept.status).toBe(403);

      // Restaurant cannot jump straight from PLACED -> READY
      const jumpReady = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.restOwner1.token}`)
        .send({ status: OrderStatus.READY });
      expect(jumpReady.status).toBe(409);

      // Other restaurant cannot update this order (404 no leakage)
      const otherRest = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.restOwner2.token}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(otherRest.status).toBe(404);

      // Record succeeded payment (simulating future payment phase)
      await prisma.payment.create({
        data: {
          orderId,
          amount: new Prisma.Decimal("320.00"),
          status: PaymentStatus.SUCCEEDED,
          providerEventId: `${runPrefix}-pay-ok`
        }
      });

      // PLACED -> ACCEPTED (restaurant owner)
      const accepted = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.restOwner1.token}`)
        .send({ status: OrderStatus.ACCEPTED });
      expect(accepted.status).toBe(200);
      expect(accepted.body.data.status).toBe(OrderStatus.ACCEPTED);

      // Customer cannot cancel after ACCEPTED
      const lateCancel = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.customer1.token}`)
        .send({ status: OrderStatus.CANCELLED });
      expect(lateCancel.status).toBe(409);

      // ACCEPTED -> READY (restaurant owner)
      const ready = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.restOwner1.token}`)
        .send({ status: OrderStatus.READY });
      expect(ready.status).toBe(200);
      expect(ready.body.data.status).toBe(OrderStatus.READY);

      // Unassigned rider cannot pick up order (404)
      const unassignedRider = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.riderUser2.token}`)
        .send({ status: OrderStatus.PICKED_UP });
      expect(unassignedRider.status).toBe(404);

      // Assign rider1 (simulating future dispatch phase)
      await prisma.order.update({
        where: { id: orderId },
        data: { riderId: fixture.rider1.id }
      });

      // READY -> PICKED_UP (assigned rider1)
      const pickedUp = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.riderUser1.token}`)
        .send({ status: OrderStatus.PICKED_UP });
      expect(pickedUp.status).toBe(200);
      expect(pickedUp.body.data.status).toBe(OrderStatus.PICKED_UP);

      // PICKED_UP -> DELIVERED (assigned rider1)
      const delivered = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.riderUser1.token}`)
        .send({ status: OrderStatus.DELIVERED });
      expect(delivered.status).toBe(200);
      expect(delivered.body.data.status).toBe(OrderStatus.DELIVERED);

      // Backward transition DELIVERED -> PICKED_UP fails with 409
      const backward = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.riderUser1.token}`)
        .send({ status: OrderStatus.PICKED_UP });
      expect(backward.status).toBe(409);

      // Verify full status history recorded in order
      const transitions = delivered.body.data.statusHistory.map(
        (h: { previousStatus: OrderStatus | null; newStatus: OrderStatus }) =>
          `${h.previousStatus ?? "INIT"}->${h.newStatus}`
      );
      expect(transitions).toEqual([
        "INIT->PLACED",
        "PLACED->ACCEPTED",
        "ACCEPTED->READY",
        "READY->PICKED_UP",
        "PICKED_UP->DELIVERED"
      ]);
    });

    it("allows CUSTOMER to cancel their own PLACED order", async () => {
      const created = await createOrderViaApi(
        fixture.customer1.token,
        fixture.restaurant1.id,
        `${runPrefix}-cust-cancel`
      );
      const orderId: string = created.body.data.id;

      const cancelled = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${fixture.customer1.token}`)
        .send({ status: OrderStatus.CANCELLED });

      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data.status).toBe(OrderStatus.CANCELLED);
    });
  });

  describe("Order retrieval authorization", () => {
    it("enforces role-scoped access and returns 404 for unauthorized or nonexistent orders", async () => {
      const created = await createOrderViaApi(
        fixture.customer1.token,
        fixture.restaurant1.id,
        `${runPrefix}-get-authz`
      );
      const orderId: string = created.body.data.id;

      await prisma.order.update({
        where: { id: orderId },
        data: { riderId: fixture.rider1.id }
      });

      // Allowed callers
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.customer1.token}`)).status
      ).toBe(200);
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.restOwner1.token}`)).status
      ).toBe(200);
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.riderUser1.token}`)).status
      ).toBe(200);
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.admin.token}`)).status
      ).toBe(200);

      // Disallowed callers -> 404 (no information leakage)
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.customer2.token}`)).status
      ).toBe(404);
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.restOwner2.token}`)).status
      ).toBe(404);
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${fixture.riderUser2.token}`)).status
      ).toBe(404);
      expect(
        (await request(app).get(`/api/orders/${randomUUID()}`).set("Authorization", `Bearer ${fixture.admin.token}`)).status
      ).toBe(404);
    });
  });
});
