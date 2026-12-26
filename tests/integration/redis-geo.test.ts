import "dotenv/config";
import { randomUUID } from "node:crypto";
import { RiderAvailability } from "@prisma/client";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RIDER_GEO_KEY, riderMetaKey } from "../../src/modules/riders/rider-availability.service";
import { findNearbyRiders } from "../../src/modules/riders/rider-location.service";

const redisUrl = process.env.TEST_REDIS_URL || process.env.REDIS_URL || "redis://127.0.0.1:6379";
const redis = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  retryStrategy: () => null
});
redis.on("error", () => {
  // Handled cleanly in beforeAll when live Redis is unavailable.
});

const runPrefix = `rgtest-${randomUUID().slice(0, 8)}`;
const riderNear = `${runPrefix}-near`;
const riderFar = `${runPrefix}-far`;
const riderStale = `${runPrefix}-stale`;

describe("Redis GEO integration (live Redis)", () => {
  beforeAll(async () => {
    try {
      await redis.connect();
      await redis.ping();
    } catch {
      throw new Error(
        "Redis is not running on port 6379. Start Docker Desktop, then run: docker compose up -d redis"
      );
    }
  });

  afterAll(async () => {
    try {
      if (redis.status === "ready") {
        await redis.zrem(RIDER_GEO_KEY, riderNear, riderFar, riderStale);
        await redis.del(riderMetaKey(riderNear), riderMetaKey(riderFar), riderMetaKey(riderStale));
        await redis.quit();
      } else {
        redis.disconnect();
      }
    } catch {
      redis.disconnect();
    }
  });

  it("stores coordinates in riders:locations and returns nearby eligible riders sorted by distance", async () => {
    const nowMs = Date.now();
    const pipe = redis.pipeline();

    // Use isolated coordinates away from Bengaluru simulation riders for deterministic assertions.
    pipe.geoadd(RIDER_GEO_KEY, 77.211, 28.615, riderNear);
    pipe.hset(riderMetaKey(riderNear), {
      riderId: riderNear,
      lat: "28.615000",
      lng: "77.211000",
      lastLocationAtMs: String(nowMs - 5_000),
      availabilityStatus: RiderAvailability.AVAILABLE,
      capacity: "3",
      activeLoad: "0",
      isActive: "true"
    });

    pipe.geoadd(RIDER_GEO_KEY, 77.225, 28.63, riderFar);
    pipe.hset(riderMetaKey(riderFar), {
      riderId: riderFar,
      lat: "28.630000",
      lng: "77.225000",
      lastLocationAtMs: String(nowMs - 5_000),
      availabilityStatus: RiderAvailability.AVAILABLE,
      capacity: "3",
      activeLoad: "1",
      isActive: "true"
    });

    pipe.geoadd(RIDER_GEO_KEY, 77.21, 28.614, riderStale);
    pipe.hset(riderMetaKey(riderStale), {
      riderId: riderStale,
      lat: "28.614000",
      lng: "77.210000",
      lastLocationAtMs: String(nowMs - 70_000),
      availabilityStatus: RiderAvailability.AVAILABLE,
      capacity: "3",
      activeLoad: "0",
      isActive: "true"
    });

    await pipe.exec();

    const results = await findNearbyRiders(28.6139, 77.209, 5, 10, {
      redisClient: redis,
      nowMs
    });
    const ids = results.map((r) => r.riderId).filter((id) => id.startsWith(runPrefix));
    expect(ids).toEqual([riderNear, riderFar]);
  });
});
