import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { OrderStatus, Prisma, RiderAvailability, UserRole } from "@prisma/client";
import type { Response } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { prisma } from "../src/config/database";
import {
  calculateEta,
  haversineDistanceKm,
  resolveDestinationForOrderStatus
} from "../src/modules/tracking/eta.service";
import {
  buildTrackingPayload,
  getActiveTrackingStreamCount,
  getAuthorizedTrackingSnapshot,
  openOrderTrackingStream
} from "../src/modules/tracking/tracking.service";
import type { TrackingEvent } from "../src/modules/tracking/tracking.types";
import { signAccessToken } from "../src/utils/jwt";

function createMockSseResponse() {
  const emitter = new EventEmitter();
  const headers: Record<string, string> = {};
  const chunks: string[] = [];
  let statusCode = 200;
  let writableEnded = false;

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
    flushHeaders() {
      // no-op
    },
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    once(event: string, listener: () => void) {
      emitter.once(event, listener);
      return res;
    },
    end() {
      writableEnded = true;
      emitter.emit("close");
    },
    get writableEnded() {
      return writableEnded;
    },
    get destroyed() {
      return false;
    }
  };

  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    headers,
    chunks,
    isEnded: () => writableEnded
  };
}

describe("Phase 7: ETA calculation", () => {
  it("computes Haversine distance and rounded positive ETA minutes", () => {
    const origin = { lat: 12.9716, lng: 77.5946 };
    const destination = { lat: 12.9352, lng: 77.6245 }; // ~5.19 km
    const dist = haversineDistanceKm(origin, destination);
    expect(dist).toBeGreaterThan(4.5);
    expect(dist).toBeLessThan(6.0);

    const eta = calculateEta({
      riderLocation: origin,
      destination,
      lastLocationAt: Date.now() - 5_000,
      speedKmh: 25
    });
    expect(eta.isEstimate).toBe(true);
    expect(eta.isStale).toBe(false);
    expect(eta.distanceKm).not.toBeNull();
    expect(eta.etaMinutes).toBeGreaterThan(0);
    expect(eta.etaMinutes).toBe(Math.max(1, Math.round(((eta.distanceKm ?? 0) / 25) * 60)));
  });

  it("returns null ETA when coordinates are missing or location is stale (>60s)", () => {
    const nowMs = Date.now();
    const missingCoords = calculateEta({
      riderLocation: null,
      destination: { lat: 12.9716, lng: 77.5946 },
      lastLocationAt: nowMs - 5_000,
      nowMs
    });
    expect(missingCoords.etaMinutes).toBeNull();
    expect(missingCoords.distanceKm).toBeNull();

    const missingDest = calculateEta({
      riderLocation: { lat: 12.9716, lng: 77.5946 },
      destination: null,
      lastLocationAt: nowMs - 5_000,
      nowMs
    });
    expect(missingDest.etaMinutes).toBeNull();

    const stale = calculateEta({
      riderLocation: { lat: 12.9716, lng: 77.5946 },
      destination: { lat: 12.9352, lng: 77.6245 },
      lastLocationAt: nowMs - 65_000,
      nowMs
    });
    expect(stale.isStale).toBe(true);
    expect(stale.etaMinutes).toBeNull();
  });

  it("uses restaurant coords before pickup, delivery coords after pickup, and null on terminal states", () => {
    const rest = { lat: 12.9716, lng: 77.5946 };
    const delivery = { lat: 12.9352, lng: 77.6245 };

    expect(resolveDestinationForOrderStatus(OrderStatus.PLACED, rest, delivery)).toEqual(rest);
    expect(resolveDestinationForOrderStatus(OrderStatus.ACCEPTED, rest, delivery)).toEqual(rest);
    expect(resolveDestinationForOrderStatus(OrderStatus.READY, rest, delivery)).toEqual(rest);
    expect(resolveDestinationForOrderStatus(OrderStatus.PICKED_UP, rest, delivery)).toEqual(delivery);
    expect(resolveDestinationForOrderStatus(OrderStatus.DELIVERED, rest, delivery)).toBeNull();
    expect(resolveDestinationForOrderStatus(OrderStatus.CANCELLED, rest, delivery)).toBeNull();
  });
});

describe("Phase 7: SSE stream lifecycle & backpressure", () => {
  it("streams snapshot, rider.assigned, rider.location, order.status, closes on DELIVERED, and cleans up", async () => {
    const mock = createMockSseResponse();
    let capturedListener: ((event: TrackingEvent) => void) | null = null;
    let unsubscribed = false;

    const basePayload = {
      orderId: randomUUID(),
      status: OrderStatus.READY,
      rider: null,
      etaMinutes: null,
      etaDistanceKm: null,
      etaIsEstimate: true as const,
      updatedAt: new Date().toISOString()
    };

    const session = await openOrderTrackingStream(basePayload.orderId, basePayload, mock.res, {
      heartbeatIntervalMs: 60_000,
      subscribe: async (_id, listener) => {
        capturedListener = listener;
        return async () => {
          unsubscribed = true;
        };
      }
    });

    expect(mock.getStatus()).toBe(200);
    expect(mock.headers["content-type"]).toContain("text/event-stream");
    expect(mock.headers["cache-control"]).toContain("no-cache");
    expect(mock.headers["connection"]).toBe("keep-alive");
    expect(mock.chunks[0]).toContain("event: tracking.snapshot");
    expect(getActiveTrackingStreamCount()).toBe(1);

    capturedListener!({
      type: "rider.assigned",
      data: {
        ...basePayload,
        rider: { id: randomUUID(), lat: 12.972, lng: 77.595, isStale: false, lastLocationAt: new Date().toISOString() },
        etaMinutes: 2,
        etaDistanceKm: 0.3
      }
    });
    capturedListener!({
      type: "rider.location",
      data: {
        ...basePayload,
        status: OrderStatus.PICKED_UP,
        rider: { id: randomUUID(), lat: 12.95, lng: 77.61, isStale: false, lastLocationAt: new Date().toISOString() },
        etaMinutes: 6,
        etaDistanceKm: 2.5
      }
    });
    capturedListener!({
      type: "tracking.completed",
      data: {
        ...basePayload,
        status: OrderStatus.DELIVERED
      }
    });

    const output = mock.chunks.join("");
    expect(output).toContain("event: rider.assigned");
    expect(output).toContain("event: rider.location");
    expect(output).toContain("event: tracking.completed");
    expect(mock.isEnded()).toBe(true);
    expect(unsubscribed).toBe(true);
    expect(getActiveTrackingStreamCount()).toBe(0);
    session.close();
  });

  it("releases subscription cleanly when a client disconnects early", async () => {
    const mock = createMockSseResponse();
    let unsubscribed = false;

    const session = await openOrderTrackingStream(
      randomUUID(),
      {
        orderId: randomUUID(),
        status: OrderStatus.PLACED,
        rider: null,
        etaMinutes: null,
        etaDistanceKm: null,
        etaIsEstimate: true,
        updatedAt: new Date().toISOString()
      },
      mock.res,
      {
        heartbeatIntervalMs: 60_000,
        subscribe: async () => async () => {
          unsubscribed = true;
        }
      }
    );

    expect(getActiveTrackingStreamCount()).toBe(1);
    session.close();
    expect(unsubscribed).toBe(true);
    expect(getActiveTrackingStreamCount()).toBe(0);
  });
});

describe("Phase 7: Tracking authz, delivery coords & freshness (live PostgreSQL)", () => {
  const runPrefix = `tracktest-${randomUUID().slice(0, 8)}`;
  const createdUserIds: string[] = [];
  const createdRestaurantIds: string[] = [];
  const createdRiderIds: string[] = [];
  const createdOrderIds: string[] = [];

  let customer1: { id: string; token: string };
  let customer2: { id: string; token: string };
  let restOwner: { id: string; token: string };
  let restaurant: { id: string };
  let riderUser: { id: string; token: string };
  let rider: { id: string };
  let orderId: string;

  async function createUser(role: UserRole, label: string) {
    const user = await prisma.user.create({
      data: {
        name: `Track ${label}`,
        email: `${runPrefix}-${label}-${randomUUID().slice(0, 6)}@example.com`,
        passwordHash: "$2a$10$testhashplaceholderfortestingonly000000000000000000",
        role
      }
    });
    createdUserIds.push(user.id);
    return { id: user.id, token: signAccessToken({ userId: user.id, role }) };
  }

  beforeAll(async () => {
    await prisma.$connect();
    customer1 = await createUser(UserRole.CUSTOMER, "c1");
    customer2 = await createUser(UserRole.CUSTOMER, "c2");
    restOwner = await createUser(UserRole.RESTAURANT, "rest");
    riderUser = await createUser(UserRole.RIDER, "rider");

    restaurant = await prisma.restaurant.create({
      data: {
        name: "Track Kitchen",
        latitude: new Prisma.Decimal("12.971600"),
        longitude: new Prisma.Decimal("77.594600"),
        isActive: true,
        userId: restOwner.id
      }
    });
    createdRestaurantIds.push(restaurant.id);

    rider = await prisma.rider.create({
      data: {
        userId: riderUser.id,
        capacity: 3,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: new Prisma.Decimal("12.960000"),
        longitude: new Prisma.Decimal("77.610000"),
        lastLocationAt: new Date(Date.now() - 120_000)
      }
    });
    createdRiderIds.push(rider.id);

    const createRes = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer1.token}`)
      .set("Idempotency-Key", `${runPrefix}-ord1`)
      .send({
        restaurantId: restaurant.id,
        deliveryLocation: { lat: 12.9352, lng: 77.6245 },
        items: [{ name: "Dosa", quantity: 2, unitPrice: 70 }]
      });
    expect(createRes.status).toBe(201);
    orderId = createRes.body.data.id;
    createdOrderIds.push(orderId);
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: createdOrderIds } } });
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

  it("blocks unauthenticated (401) and unauthorized users (404) before opening SSE", async () => {
    const unauth = await request(app).get(`/api/orders/${orderId}/track`);
    expect(unauth.status).toBe(401);

    const otherCust = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set("Authorization", `Bearer ${customer2.token}`);
    expect(otherCust.status).toBe(404);
  });

  it("returns authorized snapshot with null rider before assignment, then marks stale rider coords as null", async () => {
    const initial = await getAuthorizedTrackingSnapshot(orderId, {
      id: customer1.id,
      role: UserRole.CUSTOMER
    });
    expect(initial.rider).toBeNull();
    expect(initial.etaMinutes).toBeNull();

    // Assign rider with stale location (>60s old)
    await prisma.order.update({
      where: { id: orderId },
      data: { riderId: rider.id, status: OrderStatus.PICKED_UP }
    });

    const stalePayload = await buildTrackingPayload(orderId);
    expect(stalePayload?.rider?.isStale).toBe(true);
    expect(stalePayload?.rider?.lat).toBeNull();
    expect(stalePayload?.rider?.lng).toBeNull();
    expect(stalePayload?.rider?.lastLocationAt).not.toBeNull();
    expect(stalePayload?.etaMinutes).toBeNull();

    // Fresh location computes positive ETA to customer delivery coordinates
    const freshPayload = await buildTrackingPayload(orderId, {
      overrideRiderLocation: { lat: 12.96, lng: 77.61, lastLocationAtMs: Date.now() }
    });
    expect(freshPayload?.rider?.isStale).toBe(false);
    expect(freshPayload?.rider?.lat).toBe(12.96);
    expect(freshPayload?.etaMinutes).toBeGreaterThan(0);
    expect(freshPayload?.etaIsEstimate).toBe(true);
  });

  it("rejects out-of-range deliveryLocation coordinates on order creation", async () => {
    const res = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer1.token}`)
      .set("Idempotency-Key", `${runPrefix}-bad-delivery`)
      .send({
        restaurantId: restaurant.id,
        deliveryLocation: { lat: 99, lng: 77.6245 },
        items: [{ name: "Idli", quantity: 1, unitPrice: 40 }]
      });
    expect(res.status).toBe(400);
  });
});
