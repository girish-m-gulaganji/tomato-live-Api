import {
  OfferStatus,
  OrderStatus,
  OutboxStatus,
  Prisma,
  RiderAvailability,
  UserRole
} from "@prisma/client";
import { prisma } from "../../config/database";
import { env } from "../../config/env";
import { redis } from "../../config/redis";
import {
  enqueueDispatchJob,
  enqueueOfferTimeoutJob,
  type DispatchJobData,
  type OfferTimeoutJobData
} from "../../queues/dispatch.queue";
import type { AuthenticatedUser } from "../../types/express";
import { ApiError } from "../../utils/api-error";
import {
  isRiderOnline,
  RIDER_META_TTL_SECONDS,
  riderMetaKey
} from "../riders/rider-availability.service";
import {
  findNearbyRiders,
  type RedisGeoClient
} from "../riders/rider-location.service";
import { emitTrackingEventForOrder } from "../tracking/tracking.service";

export const OUTBOX_EVENT_ORDER_READY = "ORDER_READY_FOR_DISPATCH";
export const MAX_DISPATCH_ATTEMPTS = 5;
export const DISPATCH_RETRY_BASE_MS = 2000;

export interface DispatchDependencies {
  redisClient?: RedisGeoClient;
  scheduleDispatch?: (data: DispatchJobData, delayMs?: number) => Promise<string>;
  scheduleOfferTimeout?: (data: OfferTimeoutJobData, delayMs: number) => Promise<string>;
  radiusKm?: number;
  offerTimeoutSeconds?: number;
  maxAttempts?: number;
  retryBaseMs?: number;
  now?: () => Date;
}

export interface RiderOffersResponse {
  offers: Array<{
    offer_id: string;
    order_id: string;
  }>;
}

export interface AcceptOfferResult {
  offerId: string;
  orderId: string;
  riderId: string;
  status: OfferStatus;
  activeLoad: number;
  alreadyAccepted: boolean;
}

export interface RejectOfferResult {
  offerId: string;
  orderId: string;
  riderId: string;
  status: OfferStatus;
}

export type ProcessDispatchResult =
  | { action: "skipped"; reason: string }
  | { action: "already_offered"; offerId?: string }
  | { action: "offered"; offerId: string; riderId: string; expiresAt: string }
  | { action: "no_riders"; retryScheduled: boolean; attempt: number };

export type ProcessOfferTimeoutResult =
  | { action: "noop"; reason: string }
  | { action: "expired"; offerId: string; orderId: string; retryScheduled: boolean };

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

async function syncRiderStateToRedis(
  riderId: string,
  activeLoad: number,
  availabilityStatus: RiderAvailability,
  capacity: number,
  redisClient: RedisGeoClient = redis
): Promise<void> {
  try {
    if (redisClient.status === "wait" && redisClient.connect) {
      await redisClient.connect();
    }
    const pipe = redisClient.pipeline();
    pipe.hset(riderMetaKey(riderId), {
      activeLoad: String(activeLoad),
      availabilityStatus,
      capacity: String(capacity),
      isActive: String(availabilityStatus !== RiderAvailability.OFFLINE)
    });
    pipe.expire(riderMetaKey(riderId), RIDER_META_TTL_SECONDS);
    await pipe.exec();
  } catch {
    // PostgreSQL is authoritative; Redis sync failure must never roll back a committed assignment.
  }
}

async function verifyRiderOnlineForAssignment(
  riderId: string,
  dbLastLocationAt: Date | null,
  nowMs: number,
  redisClient: RedisGeoClient = redis
): Promise<boolean> {
  try {
    if (redisClient.status === "wait" && redisClient.connect) {
      await redisClient.connect();
    }
    const pipe = redisClient.pipeline();
    pipe.hgetall(riderMetaKey(riderId));
    const results = await pipe.exec();
    const rawMeta = results?.[0]?.[1];
    if (rawMeta && typeof rawMeta === "object") {
      const lastPingStr = (rawMeta as Record<string, string>).lastLocationAtMs;
      if (lastPingStr) {
        return isRiderOnline(Number(lastPingStr), nowMs);
      }
    }
  } catch {
    // Fall back to DB timestamp only if Redis is momentarily unavailable.
  }

  return isRiderOnline(dbLastLocationAt, nowMs);
}

async function assertRiderOwnership(
  riderId: string,
  actor: AuthenticatedUser
): Promise<{ id: string; userId: string }> {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: { id: true, userId: true }
  });

  if (!rider) {
    throw ApiError.notFound("Rider not found");
  }

  if (actor.role !== UserRole.RIDER || rider.userId !== actor.id) {
    throw ApiError.forbidden("You can only access your own dispatch offers");
  }

  return rider;
}

export async function processDispatchJob(
  data: DispatchJobData,
  deps: DispatchDependencies = {}
): Promise<ProcessDispatchResult> {
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const radiusKm = deps.radiusKm ?? env.DISPATCH_RADIUS_KM;
  const offerTimeoutMs = (deps.offerTimeoutSeconds ?? env.OFFER_TIMEOUT_SECONDS) * 1000;
  const maxAttempts = deps.maxAttempts ?? MAX_DISPATCH_ATTEMPTS;
  const retryBaseMs = deps.retryBaseMs ?? DISPATCH_RETRY_BASE_MS;
  const scheduleDispatch = deps.scheduleDispatch ?? enqueueDispatchJob;
  const scheduleOfferTimeout = deps.scheduleOfferTimeout ?? enqueueOfferTimeoutJob;
  const redisClient = deps.redisClient ?? redis;

  const orderSnapshot = await prisma.order.findUnique({
    where: { id: data.orderId },
    select: {
      id: true,
      status: true,
      riderId: true,
      dispatchCycle: true,
      dispatchAttempts: true,
      restaurant: {
        select: {
          latitude: true,
          longitude: true
        }
      }
    }
  });

  if (!orderSnapshot) {
    return { action: "skipped", reason: "order_not_found" };
  }

  if (orderSnapshot.status !== OrderStatus.READY) {
    return { action: "skipped", reason: "order_not_ready" };
  }

  if (orderSnapshot.riderId !== null) {
    return { action: "skipped", reason: "order_already_assigned" };
  }

  const cycle = orderSnapshot.dispatchCycle;

  // Exclude riders who already received an offer for this order in the current dispatch cycle.
  const priorOffers = await prisma.dispatchOffer.findMany({
    where: { orderId: orderSnapshot.id, dispatchCycle: cycle },
    select: { riderId: true, status: true, expiresAt: true, id: true }
  });

  const activePending = priorOffers.find(
    (offer) => offer.status === OfferStatus.PENDING && offer.expiresAt.getTime() > nowMs
  );
  if (activePending) {
    return { action: "already_offered", offerId: activePending.id };
  }

  const excludedRiderIds = new Set(priorOffers.map((offer) => offer.riderId));

  const nearbyCandidates = await findNearbyRiders(
    Number(orderSnapshot.restaurant.latitude.toString()),
    Number(orderSnapshot.restaurant.longitude.toString()),
    radiusKm,
    25,
    { redisClient, nowMs }
  );

  const eligibleCandidates = nearbyCandidates.filter(
    (candidate) => !excludedRiderIds.has(candidate.riderId)
  );

  for (const candidate of eligibleCandidates) {
    try {
      const txResult = await prisma.$transaction(async (tx) => {
        // Consistent lock ordering: Order FIRST, then Rider.
        const lockedOrders = await tx.$queryRaw<
          Array<{ id: string; status: OrderStatus; riderId: string | null; dispatchCycle: number }>
        >`
          SELECT id, status, "riderId", "dispatchCycle"
          FROM orders
          WHERE id = ${orderSnapshot.id}::uuid
          FOR UPDATE
        `;
        const lockedOrder = lockedOrders[0];
        if (!lockedOrder || lockedOrder.status !== OrderStatus.READY) {
          return { kind: "skipped" as const, reason: "order_not_ready" };
        }
        if (lockedOrder.riderId !== null) {
          return { kind: "skipped" as const, reason: "order_already_assigned" };
        }

        // Expire any stale pending offers before attempting to insert a new one.
        await tx.dispatchOffer.updateMany({
          where: {
            orderId: lockedOrder.id,
            status: OfferStatus.PENDING,
            expiresAt: { lte: now }
          },
          data: {
            status: OfferStatus.EXPIRED,
            respondedAt: now
          }
        });

        const existingPending = await tx.dispatchOffer.findFirst({
          where: {
            orderId: lockedOrder.id,
            status: OfferStatus.PENDING
          },
          select: { id: true }
        });
        if (existingPending) {
          return { kind: "already_offered" as const, offerId: existingPending.id };
        }

        const lockedRiders = await tx.$queryRaw<
          Array<{
            id: string;
            capacity: number;
            activeLoad: number;
            availabilityStatus: RiderAvailability;
            lastLocationAt: Date | null;
          }>
        >`
          SELECT id, capacity, "activeLoad", "availabilityStatus", "lastLocationAt"
          FROM riders
          WHERE id = ${candidate.riderId}::uuid
          FOR UPDATE
        `;
        const lockedRider = lockedRiders[0];
        if (
          !lockedRider ||
          lockedRider.availabilityStatus !== RiderAvailability.AVAILABLE ||
          lockedRider.activeLoad >= lockedRider.capacity
        ) {
          return { kind: "candidate_unavailable" as const };
        }

        const expiresAt = new Date(nowMs + offerTimeoutMs);
        const createdOffer = await tx.dispatchOffer.create({
          data: {
            orderId: lockedOrder.id,
            riderId: lockedRider.id,
            status: OfferStatus.PENDING,
            dispatchCycle: lockedOrder.dispatchCycle,
            expiresAt
          },
          select: { id: true, riderId: true, expiresAt: true }
        });

        return {
          kind: "offered" as const,
          offerId: createdOffer.id,
          riderId: createdOffer.riderId,
          expiresAt: createdOffer.expiresAt
        };
      });

      if (txResult.kind === "candidate_unavailable") {
        continue;
      }

      if (txResult.kind === "skipped") {
        return { action: "skipped", reason: txResult.reason };
      }

      if (txResult.kind === "already_offered") {
        return { action: "already_offered", offerId: txResult.offerId };
      }

      await scheduleOfferTimeout(
        {
          offerId: txResult.offerId,
          orderId: orderSnapshot.id,
          cycle
        },
        offerTimeoutMs
      );

      return {
        action: "offered",
        offerId: txResult.offerId,
        riderId: txResult.riderId,
        expiresAt: txResult.expiresAt.toISOString()
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return { action: "already_offered" };
      }
      throw error;
    }
  }

  // No eligible rider found — schedule bounded retry with exponential backoff.
  const nextAttempt = orderSnapshot.dispatchAttempts + 1;
  await prisma.order.update({
    where: { id: orderSnapshot.id },
    data: { dispatchAttempts: nextAttempt }
  });

  const retryScheduled = nextAttempt < maxAttempts;
  if (retryScheduled) {
    const delayMs = retryBaseMs * 2 ** (nextAttempt - 1);
    await scheduleDispatch(
      {
        orderId: orderSnapshot.id,
        cycle,
        attempt: nextAttempt
      },
      delayMs
    );
  }

  return {
    action: "no_riders",
    retryScheduled,
    attempt: nextAttempt
  };
}

export async function getPendingOffersForRider(
  riderId: string,
  actor: AuthenticatedUser,
  now: Date = new Date()
): Promise<RiderOffersResponse> {
  await assertRiderOwnership(riderId, actor);

  const offers = await prisma.dispatchOffer.findMany({
    where: {
      riderId,
      status: OfferStatus.PENDING,
      expiresAt: { gt: now },
      order: {
        status: OrderStatus.READY,
        riderId: null
      }
    },
    select: {
      id: true,
      orderId: true
    },
    orderBy: {
      createdAt: "asc"
    }
  });

  return {
    offers: offers.map((offer) => ({
      offer_id: offer.id,
      order_id: offer.orderId
    }))
  };
}

export async function acceptOffer(
  riderId: string,
  offerId: string,
  actor: AuthenticatedUser,
  deps: DispatchDependencies = {}
): Promise<AcceptOfferResult> {
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const redisClient = deps.redisClient ?? redis;

  await assertRiderOwnership(riderId, actor);

  const offerRef = await prisma.dispatchOffer.findUnique({
    where: { id: offerId },
    select: { id: true, orderId: true, riderId: true }
  });

  if (!offerRef || offerRef.riderId !== riderId) {
    throw ApiError.notFound("Dispatch offer not found");
  }

  // Persist expiry outside the failing transaction if the offer has already expired.
  const preCheck = await prisma.dispatchOffer.findUnique({
    where: { id: offerId },
    select: { status: true, expiresAt: true }
  });
  if (preCheck && preCheck.status === OfferStatus.PENDING && preCheck.expiresAt.getTime() <= nowMs) {
    await prisma.dispatchOffer.updateMany({
      where: {
        id: offerId,
        status: OfferStatus.PENDING,
        expiresAt: { lte: now }
      },
      data: {
        status: OfferStatus.EXPIRED,
        respondedAt: now
      }
    });
    throw ApiError.conflict("Dispatch offer has expired");
  }

  const txResult = await prisma.$transaction(async (tx) => {
    // Consistent lock ordering across the entire codebase: Order FIRST, then Rider, then Offer.
    const lockedOrders = await tx.$queryRaw<
      Array<{ id: string; status: OrderStatus; riderId: string | null }>
    >`
      SELECT id, status, "riderId"
      FROM orders
      WHERE id = ${offerRef.orderId}::uuid
      FOR UPDATE
    `;
    const lockedOrder = lockedOrders[0];
    if (!lockedOrder) {
      throw ApiError.notFound("Order not found");
    }

    const lockedRiders = await tx.$queryRaw<
      Array<{
        id: string;
        capacity: number;
        activeLoad: number;
        availabilityStatus: RiderAvailability;
        lastLocationAt: Date | null;
      }>
    >`
      SELECT id, capacity, "activeLoad", "availabilityStatus", "lastLocationAt"
      FROM riders
      WHERE id = ${riderId}::uuid
      FOR UPDATE
    `;
    const lockedRider = lockedRiders[0];
    if (!lockedRider) {
      throw ApiError.notFound("Rider not found");
    }

    const lockedOffers = await tx.$queryRaw<
      Array<{
        id: string;
        orderId: string;
        riderId: string;
        status: OfferStatus;
        expiresAt: Date;
      }>
    >`
      SELECT id, "orderId", "riderId", status, "expiresAt"
      FROM dispatch_offers
      WHERE id = ${offerId}::uuid
      FOR UPDATE
    `;
    const lockedOffer = lockedOffers[0];
    if (!lockedOffer || lockedOffer.riderId !== riderId) {
      throw ApiError.notFound("Dispatch offer not found");
    }

    // Idempotent repeated acceptance: do NOT increment activeLoad twice.
    if (
      lockedOffer.status === OfferStatus.ACCEPTED &&
      lockedOrder.riderId === riderId
    ) {
      return {
        offerId: lockedOffer.id,
        orderId: lockedOrder.id,
        riderId: lockedRider.id,
        status: OfferStatus.ACCEPTED,
        activeLoad: lockedRider.activeLoad,
        capacity: lockedRider.capacity,
        availabilityStatus: lockedRider.availabilityStatus,
        alreadyAccepted: true
      };
    }

    if (lockedOffer.status !== OfferStatus.PENDING) {
      throw ApiError.conflict(`Offer cannot be accepted in ${lockedOffer.status} status`);
    }

    if (lockedOffer.expiresAt.getTime() <= nowMs) {
      throw ApiError.conflict("Dispatch offer has expired");
    }

    if (lockedOrder.status !== OrderStatus.READY) {
      throw ApiError.conflict(`Order is not ready for assignment (status: ${lockedOrder.status})`);
    }

    if (lockedOrder.riderId !== null) {
      throw ApiError.conflict("Order has already been assigned to another rider");
    }

    if (lockedRider.availabilityStatus === RiderAvailability.OFFLINE) {
      throw ApiError.conflict("Rider is currently offline");
    }

    if (lockedRider.activeLoad >= lockedRider.capacity) {
      throw ApiError.conflict("Rider has reached maximum delivery capacity");
    }

    const online = await verifyRiderOnlineForAssignment(
      lockedRider.id,
      lockedRider.lastLocationAt,
      nowMs,
      redisClient
    );
    if (!online) {
      throw ApiError.conflict("Rider location is stale; rider is treated as offline");
    }

    const newActiveLoad = lockedRider.activeLoad + 1;
    const newAvailability =
      newActiveLoad >= lockedRider.capacity
        ? RiderAvailability.BUSY
        : RiderAvailability.AVAILABLE;

    await tx.order.update({
      where: { id: lockedOrder.id },
      data: { riderId: lockedRider.id }
    });

    await tx.rider.update({
      where: { id: lockedRider.id },
      data: {
        activeLoad: newActiveLoad,
        availabilityStatus: newAvailability
      }
    });

    await tx.dispatchOffer.update({
      where: { id: lockedOffer.id },
      data: {
        status: OfferStatus.ACCEPTED,
        acceptedAt: now,
        respondedAt: now
      }
    });

    // Cancel any competing pending offers for the same order.
    await tx.dispatchOffer.updateMany({
      where: {
        orderId: lockedOrder.id,
        id: { not: lockedOffer.id },
        status: OfferStatus.PENDING
      },
      data: {
        status: OfferStatus.CANCELLED,
        respondedAt: now
      }
    });

    await tx.orderStatusHistory.create({
      data: {
        orderId: lockedOrder.id,
        previousStatus: lockedOrder.status,
        newStatus: lockedOrder.status
      }
    });

    return {
      offerId: lockedOffer.id,
      orderId: lockedOrder.id,
      riderId: lockedRider.id,
      status: OfferStatus.ACCEPTED,
      activeLoad: newActiveLoad,
      capacity: lockedRider.capacity,
      availabilityStatus: newAvailability,
      alreadyAccepted: false
    };
  });

  if (!txResult.alreadyAccepted) {
    await syncRiderStateToRedis(
      txResult.riderId,
      txResult.activeLoad,
      txResult.availabilityStatus,
      txResult.capacity,
      redisClient
    );
    void emitTrackingEventForOrder(txResult.orderId, "rider.assigned", {
      redisClient
    });
  }

  return {
    offerId: txResult.offerId,
    orderId: txResult.orderId,
    riderId: txResult.riderId,
    status: txResult.status,
    activeLoad: txResult.activeLoad,
    alreadyAccepted: txResult.alreadyAccepted
  };
}

export async function rejectOffer(
  riderId: string,
  offerId: string,
  actor: AuthenticatedUser,
  deps: DispatchDependencies = {}
): Promise<RejectOfferResult> {
  const now = deps.now ? deps.now() : new Date();
  const scheduleDispatch = deps.scheduleDispatch ?? enqueueDispatchJob;

  await assertRiderOwnership(riderId, actor);

  const offer = await prisma.dispatchOffer.findUnique({
    where: { id: offerId },
    select: {
      id: true,
      orderId: true,
      riderId: true,
      status: true,
      expiresAt: true,
      dispatchCycle: true
    }
  });

  if (!offer || offer.riderId !== riderId) {
    throw ApiError.notFound("Dispatch offer not found");
  }

  const updated = await prisma.dispatchOffer.updateMany({
    where: {
      id: offerId,
      riderId,
      status: OfferStatus.PENDING,
      expiresAt: { gt: now }
    },
    data: {
      status: OfferStatus.REJECTED,
      respondedAt: now
    }
  });

  if (updated.count === 0) {
    throw ApiError.conflict("Offer is no longer pending or has already expired");
  }

  const order = await prisma.order.update({
    where: { id: offer.orderId },
    data: { dispatchAttempts: { increment: 1 } },
    select: { id: true, status: true, riderId: true, dispatchAttempts: true }
  });

  if (order.status === OrderStatus.READY && order.riderId === null) {
    await scheduleDispatch(
      {
        orderId: order.id,
        cycle: offer.dispatchCycle,
        attempt: order.dispatchAttempts
      },
      0
    );
  }

  return {
    offerId: offer.id,
    orderId: offer.orderId,
    riderId,
    status: OfferStatus.REJECTED
  };
}

export async function processOfferTimeoutJob(
  data: OfferTimeoutJobData,
  deps: DispatchDependencies = {}
): Promise<ProcessOfferTimeoutResult> {
  const now = deps.now ? deps.now() : new Date();
  const scheduleDispatch = deps.scheduleDispatch ?? enqueueDispatchJob;

  const result = await prisma.$transaction(async (tx) => {
    const offer = await tx.dispatchOffer.findUnique({
      where: { id: data.offerId },
      select: { id: true, orderId: true, status: true, expiresAt: true, dispatchCycle: true }
    });

    if (!offer) {
      return { kind: "noop" as const, reason: "offer_not_found" };
    }

    if (offer.status !== OfferStatus.PENDING) {
      return { kind: "noop" as const, reason: `offer_already_${offer.status.toLowerCase()}` };
    }

    if (offer.expiresAt.getTime() > now.getTime()) {
      return { kind: "noop" as const, reason: "offer_not_yet_expired" };
    }

    const updated = await tx.dispatchOffer.updateMany({
      where: {
        id: offer.id,
        status: OfferStatus.PENDING,
        expiresAt: { lte: now }
      },
      data: {
        status: OfferStatus.EXPIRED,
        respondedAt: now
      }
    });

    if (updated.count === 0) {
      return { kind: "noop" as const, reason: "race_lost" };
    }

    const order = await tx.order.findUnique({
      where: { id: offer.orderId },
      select: { id: true, status: true, riderId: true, dispatchAttempts: true }
    });

    if (!order || order.status !== OrderStatus.READY || order.riderId !== null) {
      return {
        kind: "expired" as const,
        offerId: offer.id,
        orderId: offer.orderId,
        shouldRedispatch: false,
        cycle: offer.dispatchCycle,
        attempt: 0
      };
    }

    const bumped = await tx.order.update({
      where: { id: order.id },
      data: { dispatchAttempts: { increment: 1 } },
      select: { dispatchAttempts: true }
    });

    return {
      kind: "expired" as const,
      offerId: offer.id,
      orderId: offer.orderId,
      shouldRedispatch: true,
      cycle: offer.dispatchCycle,
      attempt: bumped.dispatchAttempts
    };
  });

  if (result.kind === "noop") {
    return { action: "noop", reason: result.reason };
  }

  if (result.shouldRedispatch) {
    await scheduleDispatch(
      {
        orderId: result.orderId,
        cycle: result.cycle,
        attempt: result.attempt
      },
      0
    );
  }

  return {
    action: "expired",
    offerId: result.offerId,
    orderId: result.orderId,
    retryScheduled: result.shouldRedispatch
  };
}

export async function publishPendingOutboxEvents(
  batchSize = 25,
  scheduleDispatch: (data: DispatchJobData, delayMs?: number) => Promise<string> = enqueueDispatchJob
): Promise<number> {
  const pendingEvents = await prisma.outboxEvent.findMany({
    where: {
      status: OutboxStatus.PENDING,
      eventType: OUTBOX_EVENT_ORDER_READY
    },
    orderBy: { createdAt: "asc" },
    take: batchSize
  });

  let publishedCount = 0;

  for (const event of pendingEvents) {
    const payload = event.payload as Partial<DispatchJobData>;
    if (!payload.orderId || typeof payload.cycle !== "number") {
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          status: OutboxStatus.FAILED,
          lastError: "Invalid dispatch outbox payload"
        }
      });
      continue;
    }

    try {
      await scheduleDispatch(
        {
          orderId: payload.orderId,
          cycle: payload.cycle,
          attempt: typeof payload.attempt === "number" ? payload.attempt : 0
        },
        0
      );

      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          status: OutboxStatus.PUBLISHED,
          publishedAt: new Date(),
          attempts: { increment: 1 },
          lastError: null
        }
      });
      publishedCount += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown publish error";
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          attempts: { increment: 1 },
          lastError: message.slice(0, 500)
        }
      });
    }
  }

  return publishedCount;
}

export async function releaseRiderCapacityInRedis(
  riderId: string,
  activeLoad: number,
  availabilityStatus: RiderAvailability,
  capacity: number,
  redisClient: RedisGeoClient = redis
): Promise<void> {
  await syncRiderStateToRedis(riderId, activeLoad, availabilityStatus, capacity, redisClient);
}
