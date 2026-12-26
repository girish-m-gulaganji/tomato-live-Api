import "dotenv/config";
import { randomUUID } from "node:crypto";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeDispatchQueues,
  dispatchQueue,
  enqueueDispatchJob
} from "../../src/queues/dispatch.queue";

const redisUrl = process.env.TEST_REDIS_URL || process.env.REDIS_URL || "redis://127.0.0.1:6379";
const createdJobIds: string[] = [];
const probe = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  retryStrategy: () => null
});
probe.on("error", () => {
  // Handled cleanly in beforeAll when live Redis is unavailable.
});

describe("Phase 6: BullMQ dispatch queue integration (live Redis)", () => {
  beforeAll(async () => {
    try {
      await probe.connect();
      await probe.ping();
    } catch {
      throw new Error(
        "Redis is not running on port 6379. Start Docker Desktop, then run: docker compose up -d redis"
      );
    }
  });

  afterAll(async () => {
    if (probe.status === "ready") {
      for (const jobId of createdJobIds) {
        await dispatchQueue.remove(jobId).catch(() => undefined);
      }
      await probe.quit();
    } else {
      probe.disconnect();
    }
    await closeDispatchQueues().catch(() => undefined);
  });

  it("enqueues deterministic dispatch jobs safely without duplicates", async () => {
    const orderId = randomUUID();
    const job1 = await enqueueDispatchJob({ orderId, cycle: 1, attempt: 0 });
    const job2 = await enqueueDispatchJob({ orderId, cycle: 1, attempt: 0 });
    createdJobIds.push(job1);
    expect(job1).toBe(job2);
  });
});
