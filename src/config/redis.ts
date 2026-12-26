import Redis from "ioredis";
import { env } from "./env";

const globalForRedis = globalThis as unknown as {
  redis?: Redis;
};

function redactRedisUrl(message: string): string {
  return message.replace(/redis(?:s)?:\/\/[^\s"']+/gi, "redis://[redacted]");
}

function createRedisClient(): Redis {
  const client = new Redis(env.REDIS_URL || "redis://127.0.0.1:6379", {
    lazyConnect: true,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    connectTimeout: 3000,
    retryStrategy(times) {
      if (times > 3) {
        return null;
      }
      return Math.min(times * 200, 1000);
    }
  });

  client.on("error", (error: Error) => {
    if (env.NODE_ENV !== "test") {
      console.error(`[REDIS] Connection error: ${redactRedisUrl(error.message)}`);
    }
  });

  return client;
}

export function createBullMQConnection(role: string): Redis {
  const client = new Redis(env.REDIS_URL || "redis://127.0.0.1:6379", {
    lazyConnect: true,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectTimeout: 5000
  });

  client.on("error", (error: Error) => {
    if (env.NODE_ENV !== "test") {
      console.error(`[REDIS:${role}] Connection error: ${redactRedisUrl(error.message)}`);
    }
  });

  return client;
}

export const redis: Redis = globalForRedis.redis ?? createRedisClient();

if (env.NODE_ENV !== "production") {
  globalForRedis.redis = redis;
}

export async function connectRedis(): Promise<void> {
  if (redis.status === "ready" || redis.status === "connecting") {
    return;
  }

  try {
    await redis.connect();
    await redis.ping();
    console.log("Redis connection established.");
  } catch (error) {
    const message = error instanceof Error ? redactRedisUrl(error.message) : "Unknown Redis error";
    console.error(`Failed to connect to Redis: ${message}`);
    throw new Error("Redis connection failed");
  }
}

export async function disconnectRedis(): Promise<void> {
  if (redis.status === "end" || redis.status === "wait") {
    return;
  }

  try {
    await redis.quit();
  } catch {
    redis.disconnect();
  }
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    if (redis.status === "end") {
      return false;
    }
    if (redis.status === "wait" || redis.status === "close") {
      await redis.connect();
    }
    const pong = await redis.ping();
    return pong === "PONG";
  } catch {
    return false;
  }
}
