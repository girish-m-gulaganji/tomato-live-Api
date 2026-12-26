import { randomUUID } from "node:crypto";
import {
  OfferStatus,
  OrderStatus,
  OutboxStatus,
  PaymentStatus,
  Prisma,
  RiderAvailability,
  UserRole
} from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/app";
import { prisma } from "../../src/config/database";
import {
  acceptOffer,
  OUTBOX_EVENT_ORDER_READY,
  processDispatchJob,
  processOfferTimeoutJob,
  publishPendingOutboxEvents,
  rejectOffer
} from "../../src/modules/dispatch/dispatch.service";
import { riderMetaKey } from "../../src/modules/riders/rider-availability.service";
import type { RedisGeoClient } from "../../src/modules/riders/rider-location.service";
import { signAccessToken } from "../../src/utils/jwt";

function createInMemoryGeoRedis() {
  const geo = new Map<string, { lng: number; lat: number }>();
  const hashes = new Map<string, Record<string, string>>();

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const haversineKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
    const r = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  const client: RedisGeoClient = {
    status: "ready",
    pipeline() {
      const ops: Array<() => unknown> = [];
      const pipe = {
        geoadd(_key: string, lng: number, lat: number, member: string) {
          ops.push(() => {
            geo.set(member, { lng, lat });
            return 1;
          });
          return pipe;
        },
        hset(key: string, data: Record<string, string>) {
          ops.push(() => {
            hashes.set(key, { ...(hashes.get(key) ?? {}), ...data });
            return Object.keys(data).length;
          });
          return pipe;
        },
        expire(_key: string, _seconds: number) {
          ops.push(() => 1);
          return pipe;
        },
        set(_key: string, _val: string, _mode: "EX", _sec: number) {
          ops.push(() => "OK");
          return pipe;
        },
        hgetall(key: string) {
          ops.push(() => hashes.get(key) ?? {});
          return pipe;
        },
        async exec() {
          return ops.map((op) => [null, op()] as [Error | null, unknown]);
        }
      };
      return pipe;
    },
    async geosearch(_key: string, ...args: Array<string | number>) {
      const originLng = Number(args[1]);
      const originLat = Number(args[2]);
      const radiusKm = Number(args[4]);
      const count = Number(args[8]);

      const matches: Array<[string, string]> = [];
      for (const [member, coords] of geo.entries()) {
        const dist = haversineKm(originLat, originLng, coords.lat, coords.lng);
        if (dist <= radiusKm) {
          matches.push([member, dist.toFixed(4)]);
        }
      }
      matches.sort((a, b) => Number(a[1]) - Number(b[1]));
      return matches.slice(0, count);
    }
  };

  return {
    client,
    seedRider(
      riderId: string,
      lat: number,
      lng: number,
      opts: {
        lastLocationAtMs?: number;
        availabilityStatus?: RiderAvailability;
        capacity?: number;
        activeLoad?: number;
        isActive?: boolean;
      } = {}
    ) {
      geo.set(riderId, { lat, lng });
      hashes.set(riderMetaKey(riderId), {
        riderId,
        lat: lat.toFixed(6),
        lng: lng.toFixed(6),
        lastLocationAtMs: String(opts.lastLocationAtMs ?? Date.now()),
        availabilityStatus: opts.availabilityStatus ?? RiderAvailability.AVAILABLE,
        capacity: String(opts.capacity ?? 3),
        activeLoad: String(opts.activeLoad ?? 0),
        isActive: String(opts.isActive ?? true)
      });
    },
    clear() {
      geo.clear();
      hashes.clear();
    }
  };
}

const runPrefix = `disptest-${randomUUID().slice(0, 8)}`;
const createdUserIds: string[] = [];
const createdRestaurantIds: string[] = [];
const createdRiderIds: string[] = [];
const createdOrderIds: string[] = [];
const fakeGeo = createInMemoryGeoRedis();

async function createUser(role: UserRole, label: string) {
  const user = await prisma.user.create({
    data: {
      name: `Dispatch ${label}`,
      email: `${runPrefix}-${label}-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: "$2a$10$testhashplaceholderfortestingonly000000000000000000",
      role
    }
  });
  createdUserIds.push(user.id);
  return { id: user.id, role, token: signAccessToken({ userId: user.id, role }) };
}

async function createRiderProfile(
  userId: string,
  lat: number,
  lng: number,
  capacity = 3,
  activeLoad = 0,
  availabilityStatus: RiderAvailability = RiderAvailability.AVAILABLE,
  lastLocationAt: Date = new Date()
) {
  const rider = await prisma.rider.create({
    data: {
      userId,
      capacity,
      activeLoad,
      availabilityStatus,
      latitude: new Prisma.Decimal(lat.toFixed(6)),
      longitude: new Prisma.Decimal(lng.toFixed(6)),
      lastLocationAt
    }
  });
  createdRiderIds.push(rider.id);
  return rider;
}

async function createReadyOrder(customerId: string, restaurantId: string) {
  const order = await prisma.order.create({
    data: {
      customerId,
      restaurantId,
      status: OrderStatus.READY,
      total: new Prisma.Decimal("200.00"),
      idempotencyKey: `${runPrefix}-${randomUUID()}`
    }
  });
  createdOrderIds.push(order.id);
  return order;
}

describe("Phase 6: Automatic Dispatch Engine & Concurrency (live PostgreSQL)", () => {
  let customer: { id: string; role: UserRole; token: string };
  let restOwner: { id: string; role: UserRole; token: string };
  let restaurant: { id: string };
  let riderUser1: { id: string; role: UserRole; token: string };
  let riderUser2: { id: string; role: UserRole; token: string };
  let riderUserOffline: { id: string; role: UserRole; token: string };
  let riderUserFull: { id: string; role: UserRole; token: string };
  let rider1: { id: string };
  let rider2: { id: string };
  let riderOffline: { id: string };
  let riderFull: { id: string };

  beforeAll(async () => {
    await prisma.$connect();

    customer = await createUser(UserRole.CUSTOMER, "cust");
    restOwner = await createUser(UserRole.RESTAURANT, "rest");
    restaurant = await prisma.restaurant.create({
      data: {
        name: "Dispatch Kitchen",
        latitude: new Prisma.Decimal("12.971600"),
        longitude: new Prisma.Decimal("77.594600"),
        isActive: true,
        userId: restOwner.id
      }
    });
    createdRestaurantIds.push(restaurant.id);

    riderUser1 = await createUser(UserRole.RIDER, "r1");
    riderUser2 = await createUser(UserRole.RIDER, "r2");
    riderUserOffline = await createUser(UserRole.RIDER, "r-off");
    riderUserFull = await createUser(UserRole.RIDER, "r-full");

    rider1 = await createRiderProfile(riderUser1.id, 12.9725, 77.5955, 3, 0);
    rider2 = await createRiderProfile(riderUser2.id, 12.98, 77.602, 3, 0);
    riderOffline = await createRiderProfile(
      riderUserOffline.id,
      12.9717,
      77.5947,
      3,
      0,
      RiderAvailability.AVAILABLE,
      new Date(Date.now() - 120_000)
    );
    riderFull = await createRiderProfile(
      riderUserFull.id,
      12.9718,
      77.5948,
      1,
      1,
      RiderAvailability.BUSY
    );
  });

  beforeEach(async () => {
    fakeGeo.clear();
    const nowMs = Date.now();
    fakeGeo.seedRider(rider1.id, 12.9725, 77.5955, { lastLocationAtMs: nowMs, capacity: 3, activeLoad: 0 });
    fakeGeo.seedRider(rider2.id, 12.98, 77.602, { lastLocationAtMs: nowMs, capacity: 3, activeLoad: 0 });
    fakeGeo.seedRider(riderOffline.id, 12.9717, 77.5947, { lastLocationAtMs: nowMs - 120_000, capacity: 3, activeLoad: 0 });
    fakeGeo.seedRider(riderFull.id, 12.9718, 77.5948, { lastLocationAtMs: nowMs, capacity: 1, activeLoad: 1 });

    await prisma.rider.update({
      where: { id: rider1.id },
      data: { capacity: 3, activeLoad: 0, availabilityStatus: RiderAvailability.AVAILABLE, lastLocationAt: new Date(nowMs) }
    });
    await prisma.rider.update({
      where: { id: rider2.id },
      data: { capacity: 3, activeLoad: 0, availabilityStatus: RiderAvailability.AVAILABLE, lastLocationAt: new Date(nowMs) }
    });
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: createdOrderIds } } });
      await prisma.payment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdRiderIds.length > 0) {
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

  it("READY transition writes a durable transactional outbox event and relay publishes it safely", async () => {
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: OrderStatus.PLACED,
        total: new Prisma.Decimal("150.00"),
        idempotencyKey: `${runPrefix}-ready-outbox`
      }
    });
    createdOrderIds.push(order.id);

    await prisma.payment.create({
      data: {
        orderId: order.id,
        amount: new Prisma.Decimal("150.00"),
        status: PaymentStatus.SUCCEEDED,
        providerEventId: `${runPrefix}-pay-ready`
      }
    });

    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set("Authorization", `Bearer ${restOwner.token}`)
      .send({ status: OrderStatus.ACCEPTED });

    const readyRes = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set("Authorization", `Bearer ${restOwner.token}`)
      .send({ status: OrderStatus.READY });
    expect(readyRes.status).toBe(200);

    const outbox = await prisma.outboxEvent.findFirst({
      where: { aggregateId: order.id, eventType: OUTBOX_EVENT_ORDER_READY }
    });
    expect(outbox).not.toBeNull();

    // Ensure relay recovers PENDING events (simulating worker restart after crash)
    await prisma.outboxEvent.update({
      where: { id: outbox!.id },
      data: { status: OutboxStatus.PENDING }
    });

    const mockSchedule = vi.fn(async () => `dispatch-${order.id}-c1-a0`);
    const published = await publishPendingOutboxEvents(25, mockSchedule);
    expect(published).toBeGreaterThanOrEqual(1);
    expect(mockSchedule).toHaveBeenCalledWith(
      { orderId: order.id, cycle: 1, attempt: 0 },
      0
    );

    const updatedOutbox = await prisma.outboxEvent.findUnique({ where: { id: outbox!.id } });
    expect(updatedOutbox?.status).toBe(OutboxStatus.PUBLISHED);
  });

  it("offers READY order to nearest eligible rider, excludes offline/full, and handles duplicate jobs", async () => {
    const order = await createReadyOrder(customer.id, restaurant.id);
    const scheduleOfferTimeout = vi.fn(async () => "timeout-job");

    const first = await processDispatchJob(
      { orderId: order.id, cycle: 1, attempt: 0 },
      { redisClient: fakeGeo.client, scheduleOfferTimeout, offerTimeoutSeconds: 30 }
    );
    expect(first.action).toBe("offered");
    if (first.action === "offered") {
      expect(first.riderId).toBe(rider1.id);
    }
    expect(scheduleOfferTimeout).toHaveBeenCalledTimes(1);

    // Duplicate dispatch job must NOT create a second active offer
    const duplicate = await processDispatchJob(
      { orderId: order.id, cycle: 1, attempt: 0 },
      { redisClient: fakeGeo.client, scheduleOfferTimeout }
    );
    expect(duplicate.action).toBe("already_offered");

    // GET /api/riders/:id/offers returns exact required payload
    const offersRes = await request(app)
      .get(`/api/riders/${rider1.id}/offers`)
      .set("Authorization", `Bearer ${riderUser1.token}`);
    expect(offersRes.status).toBe(200);
    expect(offersRes.body).toEqual({
      offers: [
        {
          offer_id: first.action === "offered" ? first.offerId : "",
          order_id: order.id
        }
      ]
    });

    // Cross-rider access is forbidden
    const crossRes = await request(app)
      .get(`/api/riders/${rider1.id}/offers`)
      .set("Authorization", `Bearer ${riderUser2.token}`);
    expect(crossRes.status).toBe(403);
  });

  it("handles offer rejection, expiration, late acceptance rejection, and redispatch to next rider", async () => {
    const order = await createReadyOrder(customer.id, restaurant.id);
    const scheduleDispatch = vi.fn(async () => "next-job");
    const scheduleOfferTimeout = vi.fn(async () => "timeout-job");

    // Initial offer goes to rider1
    const firstOffer = await processDispatchJob(
      { orderId: order.id, cycle: 1, attempt: 0 },
      { redisClient: fakeGeo.client, scheduleOfferTimeout, offerTimeoutSeconds: 30 }
    );
    expect(firstOffer.action).toBe("offered");
    const offer1Id = firstOffer.action === "offered" ? firstOffer.offerId : "";

    // Rider1 rejects
    const rejected = await rejectOffer(
      rider1.id,
      offer1Id,
      { id: riderUser1.id, role: UserRole.RIDER },
      { scheduleDispatch }
    );
    expect(rejected.status).toBe(OfferStatus.REJECTED);
    expect(scheduleDispatch).toHaveBeenCalledTimes(1);

    // Duplicate rejection fails with 409
    await expect(
      rejectOffer(rider1.id, offer1Id, { id: riderUser1.id, role: UserRole.RIDER }, { scheduleDispatch })
    ).rejects.toMatchObject({ statusCode: 409 });

    // Next dispatch skips rider1 and offers rider2
    const secondOffer = await processDispatchJob(
      { orderId: order.id, cycle: 1, attempt: 1 },
      { redisClient: fakeGeo.client, scheduleOfferTimeout, offerTimeoutSeconds: 1 }
    );
    expect(secondOffer.action).toBe("offered");
    const offer2Id = secondOffer.action === "offered" ? secondOffer.offerId : "";
    expect(secondOffer.action === "offered" ? secondOffer.riderId : "").toBe(rider2.id);

    // Expire offer2 by advancing clock
    const future = new Date(Date.now() + 5_000);
    const timeoutRes = await processOfferTimeoutJob(
      { offerId: offer2Id, orderId: order.id, cycle: 1 },
      { now: () => future, scheduleDispatch }
    );
    expect(timeoutRes.action).toBe("expired");

    // Late acceptance must fail with 409
    await expect(
      acceptOffer(rider2.id, offer2Id, { id: riderUser2.id, role: UserRole.RIDER }, { redisClient: fakeGeo.client })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("prevents two riders accepting the same order and handles duplicate acceptance idempotently", async () => {
    const order = await createReadyOrder(customer.id, restaurant.id);
    const expiresAt = new Date(Date.now() + 60_000);

    // Seed one PENDING offer for rider1 and one CANCELLED-then-wait: partial unique index blocks 2 PENDING!
    // Create offer1 as PENDING, verify DB rejects a second concurrent PENDING offer for the same order.
    const offer1 = await prisma.dispatchOffer.create({
      data: { orderId: order.id, riderId: rider1.id, status: OfferStatus.PENDING, expiresAt }
    });
    await expect(
      prisma.dispatchOffer.create({
        data: { orderId: order.id, riderId: rider2.id, status: OfferStatus.PENDING, expiresAt }
      })
    ).rejects.toThrow();

    // Parallel repeated acceptance by rider1 increments activeLoad ONCE only
    const [accA, accB] = await Promise.all([
      acceptOffer(rider1.id, offer1.id, { id: riderUser1.id, role: UserRole.RIDER }, { redisClient: fakeGeo.client }),
      acceptOffer(rider1.id, offer1.id, { id: riderUser1.id, role: UserRole.RIDER }, { redisClient: fakeGeo.client })
    ]);
    expect(accA.status).toBe(OfferStatus.ACCEPTED);
    expect(accB.status).toBe(OfferStatus.ACCEPTED);
    expect([accA.alreadyAccepted, accB.alreadyAccepted].sort()).toEqual([false, true]);

    const riderAfter = await prisma.rider.findUnique({ where: { id: rider1.id } });
    expect(riderAfter?.activeLoad).toBe(1);

    // Rider2 cannot accept an already-assigned order (even with a crafted offer row)
    const lateOffer = await prisma.dispatchOffer.create({
      data: { orderId: order.id, riderId: rider2.id, status: OfferStatus.PENDING, expiresAt }
    });
    await expect(
      acceptOffer(rider2.id, lateOffer.id, { id: riderUser2.id, role: UserRole.RIDER }, { redisClient: fakeGeo.client })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("prevents two simultaneous orders from exceeding rider capacity and releases capacity exactly once on DELIVERED", async () => {
    await prisma.rider.update({
      where: { id: rider1.id },
      data: { capacity: 1, activeLoad: 0, availabilityStatus: RiderAvailability.AVAILABLE }
    });

    const orderA = await createReadyOrder(customer.id, restaurant.id);
    const orderB = await createReadyOrder(customer.id, restaurant.id);
    const expiresAt = new Date(Date.now() + 60_000);

    const offerA = await prisma.dispatchOffer.create({
      data: { orderId: orderA.id, riderId: rider1.id, status: OfferStatus.PENDING, expiresAt }
    });
    const offerB = await prisma.dispatchOffer.create({
      data: { orderId: orderB.id, riderId: rider1.id, status: OfferStatus.PENDING, expiresAt }
    });

    const results = await Promise.allSettled([
      acceptOffer(rider1.id, offerA.id, { id: riderUser1.id, role: UserRole.RIDER }, { redisClient: fakeGeo.client }),
      acceptOffer(rider1.id, offerB.id, { id: riderUser1.id, role: UserRole.RIDER }, { redisClient: fakeGeo.client })
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const riderAfterAssign = await prisma.rider.findUnique({ where: { id: rider1.id } });
    expect(riderAfterAssign?.activeLoad).toBe(1);
    expect(riderAfterAssign?.availabilityStatus).toBe(RiderAvailability.BUSY);

    const winningOrderId =
      fulfilled[0].status === "fulfilled" ? fulfilled[0].value.orderId : "";

    // Move winning order READY -> PICKED_UP -> DELIVERED
    const pickedRes = await request(app)
      .post(`/api/orders/${winningOrderId}/status`)
      .set("Authorization", `Bearer ${riderUser1.token}`)
      .send({ status: OrderStatus.PICKED_UP });
    expect(pickedRes.status).toBe(200);

    const deliveredRes = await request(app)
      .post(`/api/orders/${winningOrderId}/status`)
      .set("Authorization", `Bearer ${riderUser1.token}`)
      .send({ status: OrderStatus.DELIVERED });
    expect(deliveredRes.status).toBe(200);

    const riderAfterDelivery = await prisma.rider.findUnique({ where: { id: rider1.id } });
    expect(riderAfterDelivery?.activeLoad).toBe(0);
    expect(riderAfterDelivery?.availabilityStatus).toBe(RiderAvailability.AVAILABLE);

    // Repeated DELIVERED transition fails 409 and never makes activeLoad negative
    const repeatDelivered = await request(app)
      .post(`/api/orders/${winningOrderId}/status`)
      .set("Authorization", `Bearer ${riderUser1.token}`)
      .send({ status: OrderStatus.DELIVERED });
    expect(repeatDelivered.status).toBe(409);

    const finalRider = await prisma.rider.findUnique({ where: { id: rider1.id } });
    expect(finalRider?.activeLoad).toBe(0);
  });

  it("handles concurrent accept vs offer-timeout expiration and duplicate dispatch workers safely", async () => {
    const order = await createReadyOrder(customer.id, restaurant.id);
    const scheduleOfferTimeout = vi.fn(async () => "timeout-job");
    const scheduleDispatch = vi.fn(async () => "dispatch-job");

    // Two concurrent dispatch workers processing the same READY order -> strictly 1 PENDING offer
    const [w1, w2] = await Promise.all([
      processDispatchJob(
        { orderId: order.id, cycle: 1, attempt: 0 },
        { redisClient: fakeGeo.client, scheduleOfferTimeout, offerTimeoutSeconds: 30 }
      ),
      processDispatchJob(
        { orderId: order.id, cycle: 1, attempt: 0 },
        { redisClient: fakeGeo.client, scheduleOfferTimeout, offerTimeoutSeconds: 30 }
      )
    ]);

    const actions = [w1.action, w2.action].sort();
    expect(actions).toEqual(["already_offered", "offered"]);

    const offerCount = await prisma.dispatchOffer.count({
      where: { orderId: order.id, status: OfferStatus.PENDING }
    });
    expect(offerCount).toBe(1);

    const pendingOffer = await prisma.dispatchOffer.findFirstOrThrow({
      where: { orderId: order.id, status: OfferStatus.PENDING }
    });

    // Race acceptOffer vs processOfferTimeoutJob right at the expiry boundary
    const pastExpiry = new Date(Date.now() - 1_000);
    await prisma.dispatchOffer.update({
      where: { id: pendingOffer.id },
      data: { expiresAt: pastExpiry }
    });

    const [acceptResult, timeoutResult] = await Promise.allSettled([
      acceptOffer(
        pendingOffer.riderId,
        pendingOffer.id,
        {
          id: pendingOffer.riderId === rider1.id ? riderUser1.id : riderUser2.id,
          role: UserRole.RIDER
        },
        { redisClient: fakeGeo.client }
      ),
      processOfferTimeoutJob(
        { offerId: pendingOffer.id, orderId: order.id, cycle: 1 },
        { scheduleDispatch }
      )
    ]);

    expect(acceptResult.status).toBe("rejected");
    expect(timeoutResult.status).toBe("fulfilled");

    const orderAfter = await prisma.order.findUnique({ where: { id: order.id } });
    expect(orderAfter?.riderId).toBeNull();
    const offerAfter = await prisma.dispatchOffer.findUnique({ where: { id: pendingOffer.id } });
    expect(offerAfter?.status).toBe(OfferStatus.EXPIRED);
  });
});
