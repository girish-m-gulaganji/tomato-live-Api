import { randomUUID } from "node:crypto";
import { RiderAvailability, UserRole } from "@prisma/client";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface StoredRider {
  id: string;
  userId: string;
  capacity: number;
  activeLoad: number;
  availabilityStatus: RiderAvailability;
  lastLocationAt: Date | null;
  latitude: string;
  longitude: string;
}

const { ridersById, geoStore, hashStore, pingStore, fakeRedis } = vi.hoisted(() => {
  const riders = new Map<string, StoredRider>();
  const geo = new Map<string, { lng: number; lat: number }>();
  const hashes = new Map<string, Record<string, string>>();
  const pings = new Map<string, string>();

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const calcHaversineKm = (lat1: number, lng1: number, lat2: number, lng2: number): number => {
    const r = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  const client = {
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
        set(key: string, value: string, _mode: "EX", _seconds: number) {
          ops.push(() => {
            pings.set(key, value);
            return "OK";
          });
          return pipe;
        },
        hgetall(key: string) {
          ops.push(() => hashes.get(key) ?? {});
          return pipe;
        },
        async exec(): Promise<Array<[Error | null, unknown]>> {
          return ops.map((op) => [null, op()]);
        }
      };
      return pipe;
    },
    async geosearch(_key: string, ...args: Array<string | number>): Promise<unknown[]> {
      // Expected args: FROMLONLAT, lng, lat, BYRADIUS, radiusKm, km, ASC, COUNT, count, WITHDIST
      const originLng = Number(args[1]);
      const originLat = Number(args[2]);
      const radiusKm = Number(args[4]);
      const count = Number(args[8]);

      const matches: Array<[string, string]> = [];
      for (const [member, coords] of geo.entries()) {
        const dist = calcHaversineKm(originLat, originLng, coords.lat, coords.lng);
        if (dist <= radiusKm) {
          matches.push([member, dist.toFixed(4)]);
        }
      }
      matches.sort((a, b) => Number(a[1]) - Number(b[1]));
      return matches.slice(0, count);
    }
  };

  return {
    ridersById: riders,
    geoStore: geo,
    hashStore: hashes,
    pingStore: pings,
    fakeRedis: client
  };
});

vi.mock("../src/config/database", () => ({
  prisma: {
    rider: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        return ridersById.get(where.id) ?? null;
      }),
      update: vi.fn(
        async ({
          where,
          data
        }: {
          where: { id: string };
          data: { latitude: { toString: () => string }; longitude: { toString: () => string }; lastLocationAt: Date };
        }) => {
          const existing = ridersById.get(where.id);
          if (!existing) throw new Error("Rider not found");
          const updated: StoredRider = {
            ...existing,
            latitude: data.latitude.toString(),
            longitude: data.longitude.toString(),
            lastLocationAt: data.lastLocationAt
          };
          ridersById.set(where.id, updated);
          return updated;
        }
      )
    }
  },
  connectDatabase: vi.fn(),
  disconnectDatabase: vi.fn(),
  checkDatabaseHealth: vi.fn(async () => true)
}));

vi.mock("../src/config/redis", () => ({
  redis: fakeRedis,
  createBullMQConnection: vi.fn(() => fakeRedis),
  connectRedis: vi.fn(),
  disconnectRedis: vi.fn(),
  checkRedisHealth: vi.fn(async () => true)
}));

import app from "../src/app";
import {
  assertRiderCanAcceptLoad,
  evaluateRiderAvailability,
  isRiderOnline,
  RIDER_ONLINE_WINDOW_MS,
  riderMetaKey
} from "../src/modules/riders/rider-availability.service";
import { findNearbyRiders } from "../src/modules/riders/rider-location.service";
import { signAccessToken } from "../src/utils/jwt";

describe("Phase 5: Rider Location API, Availability & Redis GEO (isolated tests)", () => {
  const rider1UserId = randomUUID();
  const rider1Id = randomUUID();
  const rider2UserId = randomUUID();
  const rider2Id = randomUUID();
  const customerUserId = randomUUID();
  const adminUserId = randomUUID();

  let rider1Token: string;
  let customerToken: string;
  let adminToken: string;

  beforeEach(() => {
    ridersById.clear();
    geoStore.clear();
    hashStore.clear();
    pingStore.clear();

    ridersById.set(rider1Id, {
      id: rider1Id,
      userId: rider1UserId,
      capacity: 3,
      activeLoad: 1,
      availabilityStatus: RiderAvailability.AVAILABLE,
      lastLocationAt: null,
      latitude: "12.971600",
      longitude: "77.594600"
    });
    ridersById.set(rider2Id, {
      id: rider2Id,
      userId: rider2UserId,
      capacity: 2,
      activeLoad: 0,
      availabilityStatus: RiderAvailability.AVAILABLE,
      lastLocationAt: null,
      latitude: "12.975000",
      longitude: "77.590000"
    });

    rider1Token = signAccessToken({ userId: rider1UserId, role: UserRole.RIDER });
    customerToken = signAccessToken({ userId: customerUserId, role: UserRole.CUSTOMER });
    adminToken = signAccessToken({ userId: adminUserId, role: UserRole.ADMIN });
  });

  describe("POST /api/riders/:id/location", () => {
    it("accepts a valid rider location update, stores in Redis GEO, and syncs DB", async () => {
      const res = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.9716, lng: 77.5946 });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.riderId).toBe(rider1Id);
      expect(res.body.data.persistedToDb).toBe(true);
      expect(Number.isNaN(Date.parse(res.body.data.updatedAt))).toBe(false);
      expect(geoStore.get(rider1Id)).toEqual({ lat: 12.9716, lng: 77.5946 });
      expect(ridersById.get(rider1Id)?.lastLocationAt).toBeInstanceOf(Date);
    });

    it("throttles redundant PostgreSQL writes for rapid 5-second pings while updating Redis", async () => {
      const first = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.9716, lng: 77.5946 });
      expect(first.body.data.persistedToDb).toBe(true);

      const second = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.972, lng: 77.595 });
      expect(second.status).toBe(200);
      expect(second.body.data.persistedToDb).toBe(false);
      expect(geoStore.get(rider1Id)).toEqual({ lat: 12.972, lng: 77.595 });
    });

    it("allows ADMIN to update any rider location", async () => {
      const res = await request(app)
        .post(`/api/riders/${rider2Id}/location`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ lat: 12.975, lng: 77.59 });

      expect(res.status).toBe(200);
      expect(res.body.data.riderId).toBe(rider2Id);
    });

    it("rejects invalid lat/lng and client attempts to manipulate activeLoad, availabilityStatus, or timestamp", async () => {
      const badLat = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 95, lng: 77.5946 });
      expect(badLat.status).toBe(400);

      const badLng = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.9716, lng: -181 });
      expect(badLng.status).toBe(400);

      const spoofLoad = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.9716, lng: 77.5946, activeLoad: 0 });
      expect(spoofLoad.status).toBe(400);

      const spoofStatus = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.9716, lng: 77.5946, availabilityStatus: "AVAILABLE" });
      expect(spoofStatus.status).toBe(400);

      const spoofTs = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.9716, lng: 77.5946, lastLocationAt: new Date().toISOString() });
      expect(spoofTs.status).toBe(400);
    });

    it("rejects unauthenticated (401), CUSTOMER (403), cross-rider (403), and nonexistent rider (404)", async () => {
      const unauth = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .send({ lat: 12.9716, lng: 77.5946 });
      expect(unauth.status).toBe(401);

      const asCustomer = await request(app)
        .post(`/api/riders/${rider1Id}/location`)
        .set("Authorization", `Bearer ${customerToken}`)
        .send({ lat: 12.9716, lng: 77.5946 });
      expect(asCustomer.status).toBe(403);

      const crossRider = await request(app)
        .post(`/api/riders/${rider2Id}/location`)
        .set("Authorization", `Bearer ${rider1Token}`)
        .send({ lat: 12.975, lng: 77.59 });
      expect(crossRider.status).toBe(403);

      const missing = await request(app)
        .post(`/api/riders/${randomUUID()}/location`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ lat: 12.975, lng: 77.59 });
      expect(missing.status).toBe(404);
    });
  });

  describe("Availability rules", () => {
    it("treats recent pings (<=60s) as online and stale pings (>60s) as OFFLINE", () => {
      const nowMs = Date.now();
      expect(isRiderOnline(nowMs - 5_000, nowMs)).toBe(true);
      expect(isRiderOnline(nowMs - RIDER_ONLINE_WINDOW_MS, nowMs)).toBe(true);
      expect(isRiderOnline(nowMs - (RIDER_ONLINE_WINDOW_MS + 1), nowMs)).toBe(false);
      expect(isRiderOnline(null, nowMs)).toBe(false);

      const staleEval = evaluateRiderAvailability({
        availabilityStatus: RiderAvailability.AVAILABLE,
        capacity: 3,
        activeLoad: 0,
        lastLocationAt: nowMs - 65_000,
        nowMs
      });
      expect(staleEval.isOnline).toBe(false);
      expect(staleEval.effectiveStatus).toBe(RiderAvailability.OFFLINE);
      expect(staleEval.isEligibleForDispatch).toBe(false);
    });

    it("marks full-capacity riders as BUSY/ineligible and blocks exceeding capacity", () => {
      const nowMs = Date.now();
      const fullEval = evaluateRiderAvailability({
        availabilityStatus: RiderAvailability.AVAILABLE,
        capacity: 2,
        activeLoad: 2,
        lastLocationAt: nowMs - 5_000,
        nowMs
      });
      expect(fullEval.isAtCapacity).toBe(true);
      expect(fullEval.effectiveStatus).toBe(RiderAvailability.BUSY);
      expect(fullEval.isEligibleForDispatch).toBe(false);
      expect(() => assertRiderCanAcceptLoad(2, 2)).toThrow(/capacity/i);
    });
  });

  describe("findNearbyRiders (Redis GEO)", () => {
    it("returns eligible riders ordered by distance and excludes far, offline, full, and inactive riders", async () => {
      const nowMs = Date.now();
      const seedRider = (
        id: string,
        lat: number,
        lng: number,
        opts: {
          ageMs?: number;
          status?: RiderAvailability;
          capacity?: number;
          activeLoad?: number;
          isActive?: boolean;
        } = {}
      ) => {
        geoStore.set(id, { lat, lng });
        hashStore.set(riderMetaKey(id), {
          riderId: id,
          lat: lat.toFixed(6),
          lng: lng.toFixed(6),
          lastLocationAtMs: String(nowMs - (opts.ageMs ?? 5_000)),
          availabilityStatus: opts.status ?? RiderAvailability.AVAILABLE,
          capacity: String(opts.capacity ?? 3),
          activeLoad: String(opts.activeLoad ?? 0),
          isActive: String(opts.isActive ?? true)
        });
      };

      // Restaurant origin: 12.9716, 77.5946
      seedRider("rider-farther", 12.985, 77.605); // ~1.87 km
      seedRider("rider-closest", 12.973, 77.596); // ~0.22 km
      seedRider("rider-outside-radius", 13.09, 77.7); // > 15 km
      seedRider("rider-stale-offline", 12.972, 77.595, { ageMs: 65_000 });
      seedRider("rider-full-capacity", 12.9721, 77.5951, { capacity: 2, activeLoad: 2 });
      seedRider("rider-inactive", 12.9722, 77.5952, { isActive: false });
      seedRider("rider-status-offline", 12.9723, 77.5953, { status: RiderAvailability.OFFLINE });

      const nearby = await findNearbyRiders(12.9716, 77.5946, 5, 10, {
        redisClient: fakeRedis,
        nowMs
      });

      expect(nearby.map((r) => r.riderId)).toEqual(["rider-closest", "rider-farther"]);
      expect(nearby[0].distanceKm).toBeLessThan(nearby[1].distanceKm);
    });
  });
});
