import { OrderStatus, UserRole } from "@prisma/client";
import type { Response } from "express";
import { prisma } from "../../config/database";
import { redis } from "../../config/redis";
import {
  publishTrackingEvent,
  subscribeToOrderTracking
} from "../../config/redis-pubsub";
import type { AuthenticatedUser } from "../../types/express";
import { ApiError } from "../../utils/api-error";
import { isRiderOnline, riderMetaKey } from "../riders/rider-availability.service";
import type { RedisGeoClient } from "../riders/rider-location.service";
import {
  calculateEta,
  resolveDestinationForOrderStatus,
  type Coordinates
} from "./eta.service";
import type {
  TrackingEvent,
  TrackingEventType,
  TrackingPayload
} from "./tracking.types";

export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const TERMINAL_ORDER_STATUSES = new Set<OrderStatus>([
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED
]);

const activeStreamClosers = new Set<() => void>();

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return TERMINAL_ORDER_STATUSES.has(status);
}

export function closeAllTrackingStreams(): void {
  for (const close of Array.from(activeStreamClosers)) {
    close();
  }
}

export function getActiveTrackingStreamCount(): number {
  return activeStreamClosers.size;
}

export function formatSseEvent(event: TrackingEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

async function readRiderLiveLocationFromRedis(
  riderId: string,
  redisClient: RedisGeoClient = redis
): Promise<{ coords: Coordinates; lastLocationAtMs: number } | null> {
  try {
    if (redisClient.status === "wait" && redisClient.connect) {
      await redisClient.connect();
    }
    if (redisClient.status !== "ready") {
      return null;
    }

    const pipe = redisClient.pipeline();
    pipe.hgetall(riderMetaKey(riderId));
    const results = await pipe.exec();
    const rawMeta = results?.[0]?.[1];
    if (!rawMeta || typeof rawMeta !== "object") {
      return null;
    }

    const meta = rawMeta as Record<string, string>;
    const lat = Number(meta.lat);
    const lng = Number(meta.lng);
    const lastLocationAtMs = Number(meta.lastLocationAtMs);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(lastLocationAtMs)) {
      return null;
    }

    return { coords: { lat, lng }, lastLocationAtMs };
  } catch {
    return null;
  }
}

export async function buildTrackingPayload(
  orderId: string,
  options?: {
    overrideRiderLocation?: { lat: number; lng: number; lastLocationAtMs: number };
    redisClient?: RedisGeoClient;
    nowMs?: number;
  }
): Promise<TrackingPayload | null> {
  const nowMs = options?.nowMs ?? Date.now();
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      deliveryLatitude: true,
      deliveryLongitude: true,
      updatedAt: true,
      restaurant: {
        select: {
          latitude: true,
          longitude: true
        }
      },
      rider: {
        select: {
          id: true,
          latitude: true,
          longitude: true,
          lastLocationAt: true
        }
      }
    }
  });

  if (!order) {
    return null;
  }

  const restaurantCoords: Coordinates = {
    lat: Number(order.restaurant.latitude.toString()),
    lng: Number(order.restaurant.longitude.toString())
  };

  const deliveryCoords: Coordinates | null =
    order.deliveryLatitude !== null && order.deliveryLongitude !== null
      ? {
          lat: Number(order.deliveryLatitude.toString()),
          lng: Number(order.deliveryLongitude.toString())
        }
      : null;

  const destination = resolveDestinationForOrderStatus(
    order.status,
    restaurantCoords,
    deliveryCoords
  );

  if (!order.rider) {
    return {
      orderId: order.id,
      status: order.status,
      rider: null,
      etaMinutes: null,
      etaDistanceKm: null,
      etaIsEstimate: true,
      updatedAt: new Date(nowMs).toISOString()
    };
  }

  let riderCoords: Coordinates | null = {
    lat: Number(order.rider.latitude.toString()),
    lng: Number(order.rider.longitude.toString())
  };
  let lastLocationAtMs: number | null = order.rider.lastLocationAt
    ? order.rider.lastLocationAt.getTime()
    : null;

  if (options?.overrideRiderLocation) {
    riderCoords = {
      lat: options.overrideRiderLocation.lat,
      lng: options.overrideRiderLocation.lng
    };
    lastLocationAtMs = options.overrideRiderLocation.lastLocationAtMs;
  } else {
    const redisLive = await readRiderLiveLocationFromRedis(
      order.rider.id,
      options?.redisClient
    );
    if (redisLive && (lastLocationAtMs === null || redisLive.lastLocationAtMs >= lastLocationAtMs)) {
      riderCoords = redisLive.coords;
      lastLocationAtMs = redisLive.lastLocationAtMs;
    }
  }

  const isFresh = isRiderOnline(lastLocationAtMs, nowMs);
  const eta = calculateEta({
    riderLocation: isFresh ? riderCoords : null,
    destination,
    lastLocationAt: lastLocationAtMs,
    nowMs
  });

  return {
    orderId: order.id,
    status: order.status,
    rider: {
      id: order.rider.id,
      lat: isFresh && riderCoords ? riderCoords.lat : null,
      lng: isFresh && riderCoords ? riderCoords.lng : null,
      isStale: !isFresh,
      lastLocationAt: lastLocationAtMs !== null ? new Date(lastLocationAtMs).toISOString() : null
    },
    etaMinutes: eta.etaMinutes,
    etaDistanceKm: eta.distanceKm,
    etaIsEstimate: true,
    updatedAt: new Date(nowMs).toISOString()
  };
}

export async function getAuthorizedTrackingSnapshot(
  orderId: string,
  actor: AuthenticatedUser
): Promise<TrackingPayload> {
  const accessCheck = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      customerId: true,
      restaurant: { select: { userId: true } },
      rider: { select: { userId: true } }
    }
  });

  if (!accessCheck) {
    throw ApiError.notFound("Order not found");
  }

  const allowed =
    actor.role === UserRole.ADMIN ||
    (actor.role === UserRole.CUSTOMER && accessCheck.customerId === actor.id) ||
    (actor.role === UserRole.RESTAURANT && accessCheck.restaurant.userId === actor.id) ||
    (actor.role === UserRole.RIDER && accessCheck.rider?.userId === actor.id);

  if (!allowed) {
    throw ApiError.notFound("Order not found");
  }

  const snapshot = await buildTrackingPayload(orderId);
  if (!snapshot) {
    throw ApiError.notFound("Order not found");
  }

  return snapshot;
}

export async function emitTrackingEventForOrder(
  orderId: string,
  eventType: TrackingEventType,
  options?: {
    overrideRiderLocation?: { lat: number; lng: number; lastLocationAtMs: number };
    redisClient?: RedisGeoClient;
  }
): Promise<void> {
  try {
    const payload = await buildTrackingPayload(orderId, options);
    if (!payload) {
      return;
    }

    await publishTrackingEvent(orderId, {
      type: eventType,
      data: payload
    });
  } catch {
    // Non-blocking: tracking publication failures must not break core transactions.
  }
}

export async function emitRiderLocationToAssignedOrders(
  riderId: string,
  lat: number,
  lng: number,
  lastLocationAtMs: number,
  redisClient?: RedisGeoClient
): Promise<void> {
  try {
    const activeOrders = await prisma.order.findMany({
      where: {
        riderId,
        status: {
          in: [
            OrderStatus.PLACED,
            OrderStatus.ACCEPTED,
            OrderStatus.READY,
            OrderStatus.PICKED_UP
          ]
        }
      },
      select: { id: true }
    });

    await Promise.allSettled(
      activeOrders.map((order) =>
        emitTrackingEventForOrder(order.id, "rider.location", {
          overrideRiderLocation: { lat, lng, lastLocationAtMs },
          redisClient
        })
      )
    );
  } catch {
    // Non-blocking best-effort broadcast.
  }
}

export interface TrackingStreamSession {
  close: () => void;
}

export async function openOrderTrackingStream(
  orderId: string,
  initialSnapshot: TrackingPayload,
  res: Response,
  options?: {
    heartbeatIntervalMs?: number;
    subscribe?: (
      id: string,
      listener: (event: TrackingEvent) => void
    ) => Promise<() => Promise<void>>;
  }
): Promise<TrackingStreamSession> {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let closed = false;
  let unsubscribe: (() => Promise<void>) | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let waitingForDrain = false;

  const safeWrite = (chunk: string): void => {
    if (closed || res.writableEnded || res.destroyed) {
      return;
    }

    // Backpressure protection: avoid unbounded memory buffering on stalled clients.
    if (waitingForDrain) {
      return;
    }

    const ok = res.write(chunk);
    if (!ok) {
      waitingForDrain = true;
      res.once("drain", () => {
        waitingForDrain = false;
      });
    }
  };

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    activeStreamClosers.delete(close);

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }

    if (unsubscribe) {
      const cleanup = unsubscribe;
      unsubscribe = null;
      void cleanup().catch(() => undefined);
    }

    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  activeStreamClosers.add(close);

  // Send initial snapshot immediately upon connection/reconnection.
  safeWrite(
    formatSseEvent({
      type: "tracking.snapshot",
      data: initialSnapshot
    })
  );

  if (isTerminalOrderStatus(initialSnapshot.status)) {
    safeWrite(
      formatSseEvent({
        type: "tracking.completed",
        data: initialSnapshot
      })
    );
    close();
    return { close };
  }

  const subscribeFn = options?.subscribe ?? subscribeToOrderTracking;
  unsubscribe = await subscribeFn(orderId, (event: TrackingEvent) => {
    if (closed) {
      return;
    }

    safeWrite(formatSseEvent(event));

    if (event.type === "tracking.completed" || isTerminalOrderStatus(event.data.status)) {
      close();
    }
  });

  if (closed) {
    void unsubscribe().catch(() => undefined);
    unsubscribe = null;
    return { close };
  }

  const heartbeatIntervalMs = options?.heartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS;
  heartbeatTimer = setInterval(() => {
    safeWrite(": heartbeat\n\n");
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  return { close };
}
