import "dotenv/config";
import { randomUUID } from "node:crypto";
import { OrderStatus } from "@prisma/client";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderTrackingChannel } from "../../src/config/redis-pubsub";
import type { TrackingEvent } from "../../src/modules/tracking/tracking.types";

const redisUrl = process.env.TEST_REDIS_URL || process.env.REDIS_URL || "redis://127.0.0.1:6379";

const pub = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  retryStrategy: () => null
});
const sub = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  retryStrategy: () => null
});

pub.on("error", () => {});
sub.on("error", () => {});

describe("Phase 7: Redis Pub/Sub cross-connection integration (live Redis)", () => {
  beforeAll(async () => {
    try {
      await Promise.all([pub.connect(), sub.connect()]);
      await pub.ping();
    } catch {
      throw new Error(
        "Redis is not running on port 6379. Start Docker Desktop, then run: docker compose up -d redis"
      );
    }
  });

  afterAll(async () => {
    await Promise.allSettled([
      pub.status === "ready" ? pub.quit() : Promise.resolve(pub.disconnect()),
      sub.status === "ready" ? sub.quit() : Promise.resolve(sub.disconnect())
    ]);
  });

  it("delivers tracking events from publisher connection to subscriber connection", async () => {
    const orderId = randomUUID();
    const channel = orderTrackingChannel(orderId);
    const event: TrackingEvent = {
      type: "rider.location",
      data: {
        orderId,
        status: OrderStatus.PICKED_UP,
        rider: {
          id: randomUUID(),
          lat: 12.9716,
          lng: 77.5946,
          isStale: false,
          lastLocationAt: new Date().toISOString()
        },
        etaMinutes: 12,
        etaDistanceKm: 5.0,
        etaIsEstimate: true,
        updatedAt: new Date().toISOString()
      }
    };

    const received = new Promise<TrackingEvent>((resolve) => {
      sub.on("message", (ch, msg) => {
        if (ch === channel) {
          resolve(JSON.parse(msg) as TrackingEvent);
        }
      });
    });

    await sub.subscribe(channel);
    await pub.publish(channel, JSON.stringify(event));
    const got = await received;
    await sub.unsubscribe(channel);

    expect(got).toEqual(event);
  });
});
