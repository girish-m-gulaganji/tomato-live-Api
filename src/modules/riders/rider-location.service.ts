import { Prisma, RiderAvailability, UserRole } from "@prisma/client";
import { prisma } from "../../config/database";
import { redis } from "../../config/redis";
import type { AuthenticatedUser } from "../../types/express";
import { ApiError } from "../../utils/api-error";
import {
  evaluateRiderAvailability,
  RIDER_DB_SYNC_INTERVAL_MS,
  RIDER_GEO_KEY,
  RIDER_META_TTL_SECONDS,
  riderLastPingKey,
  riderMetaKey
} from "./rider-availability.service";
import { emitRiderLocationToAssignedOrders } from "../tracking/tracking.service";

export interface UpdateRiderLocationResult {
  riderId: string;
  updatedAt: string;
  persistedToDb: boolean;
}

export interface NearbyRiderResult {
  riderId: string;
  distanceKm: number;
  lat: number;
  lng: number;
  lastLocationAt: string;
  availabilityStatus: RiderAvailability;
  capacity: number;
  activeLoad: number;
}

export interface RedisGeoClient {
  status?: string;
  connect?: () => Promise<void>;
  pipeline: () => {
    geoadd: (key: string, longitude: number, latitude: number, member: string) => unknown;
    hset: (key: string, data: Record<string, string>) => unknown;
    expire: (key: string, seconds: number) => unknown;
    set: (key: string, value: string, expiryMode: "EX", seconds: number) => unknown;
    hgetall: (key: string) => unknown;
    zrem?: (key: string, ...members: string[]) => unknown;
    exec: () => Promise<Array<[Error | null, unknown]> | null>;
  };
  geosearch: (key: string, ...args: Array<string | number>) => Promise<unknown[]>;
}

async function ensureRedisReady(client: RedisGeoClient): Promise<void> {
  if (client.status === "wait" && client.connect) {
    await client.connect();
  }
}

export async function updateRiderLocation(
  riderId: string,
  lat: number,
  lng: number,
  actor: AuthenticatedUser,
  redisClient: RedisGeoClient = redis
): Promise<UpdateRiderLocationResult> {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: {
      id: true,
      userId: true,
      capacity: true,
      activeLoad: true,
      availabilityStatus: true,
      lastLocationAt: true
    }
  });

  if (!rider) {
    throw ApiError.notFound("Rider not found");
  }

  if (actor.role !== UserRole.ADMIN && rider.userId !== actor.id) {
    throw ApiError.forbidden("You can only update your own rider location");
  }

  const now = new Date();
  const nowMs = now.getTime();
  const isActive = rider.availabilityStatus !== RiderAvailability.OFFLINE;

  await ensureRedisReady(redisClient);

  const pipeline = redisClient.pipeline();
  // Redis GEOADD order is strictly: longitude, latitude, member
  pipeline.geoadd(RIDER_GEO_KEY, lng, lat, rider.id);
  pipeline.hset(riderMetaKey(rider.id), {
    riderId: rider.id,
    lat: lat.toFixed(6),
    lng: lng.toFixed(6),
    lastLocationAtMs: String(nowMs),
    availabilityStatus: rider.availabilityStatus,
    capacity: String(rider.capacity),
    activeLoad: String(rider.activeLoad),
    isActive: String(isActive)
  });
  pipeline.expire(riderMetaKey(rider.id), RIDER_META_TTL_SECONDS);
  pipeline.set(riderLastPingKey(rider.id), String(nowMs), "EX", RIDER_META_TTL_SECONDS);
  await pipeline.exec();

  const shouldPersistToDb =
    rider.lastLocationAt === null ||
    nowMs - rider.lastLocationAt.getTime() >= RIDER_DB_SYNC_INTERVAL_MS;

  if (shouldPersistToDb) {
    await prisma.rider.update({
      where: { id: rider.id },
      data: {
        latitude: new Prisma.Decimal(lat.toFixed(6)),
        longitude: new Prisma.Decimal(lng.toFixed(6)),
        lastLocationAt: now
      }
    });
  }

  void emitRiderLocationToAssignedOrders(rider.id, lat, lng, nowMs, redisClient);

  return {
    riderId: rider.id,
    updatedAt: now.toISOString(),
    persistedToDb: shouldPersistToDb
  };
}

function parseGeoSearchRows(raw: unknown): Array<{ riderId: string; distanceKm: number }> {
  if (!Array.isArray(raw)) {
    return [];
  }

  const parsed: Array<{ riderId: string; distanceKm: number }> = [];

  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 2) {
      continue;
    }

    const riderId = String(row[0]);
    const distanceKm = Number(row[1]);

    if (!riderId || !Number.isFinite(distanceKm)) {
      continue;
    }

    parsed.push({ riderId, distanceKm });
  }

  return parsed;
}

function parseRiderAvailability(value: string | undefined): RiderAvailability {
  if (
    value === RiderAvailability.AVAILABLE ||
    value === RiderAvailability.BUSY ||
    value === RiderAvailability.OFFLINE
  ) {
    return value;
  }
  return RiderAvailability.OFFLINE;
}

export async function findNearbyRiders(
  lat: number,
  lng: number,
  radiusKm: number,
  limit = 10,
  options?: {
    redisClient?: RedisGeoClient;
    nowMs?: number;
  }
): Promise<NearbyRiderResult[]> {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw ApiError.validationError("Latitude must be between -90 and 90");
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw ApiError.validationError("Longitude must be between -180 and 180");
  }
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) {
    throw ApiError.validationError("radiusKm must be greater than zero");
  }
  if (!Number.isInteger(limit) || limit <= 0) {
    throw ApiError.validationError("limit must be a positive integer");
  }

  const client = options?.redisClient ?? redis;
  const nowMs = options?.nowMs ?? Date.now();

  await ensureRedisReady(client);

  // Over-fetch candidates generously so dense areas with offline/busy riders do not starve results.
  const candidateLimit = Math.min(Math.max(limit * 20, 200), 1000);

  const rawCandidates = await client.geosearch(
    RIDER_GEO_KEY,
    "FROMLONLAT",
    lng,
    lat,
    "BYRADIUS",
    radiusKm,
    "km",
    "ASC",
    "COUNT",
    candidateLimit,
    "WITHDIST"
  );

  const candidates = parseGeoSearchRows(rawCandidates);
  if (candidates.length === 0) {
    return [];
  }

  const metaPipeline = client.pipeline();
  for (const candidate of candidates) {
    metaPipeline.hgetall(riderMetaKey(candidate.riderId));
  }
  const metaResults = await metaPipeline.exec();
  if (!metaResults) {
    return [];
  }

  const eligibleRiders: NearbyRiderResult[] = [];
  const expiredGeoMembers: string[] = [];

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const [metaError, rawMeta] = metaResults[index] ?? [null, null];

    if (metaError || !rawMeta || typeof rawMeta !== "object") {
      continue;
    }

    const meta = rawMeta as Record<string, string>;
    if (!meta.lastLocationAtMs) {
      // Metadata hash TTL expired — prune ghost member from GEO index so it never bloats lookups.
      expiredGeoMembers.push(candidate.riderId);
      continue;
    }

    const lastLocationAtMs = Number(meta.lastLocationAtMs);
    const capacity = Number(meta.capacity ?? 0);
    const activeLoad = Number(meta.activeLoad ?? 0);
    const storedStatus = parseRiderAvailability(meta.availabilityStatus);
    const isActive = meta.isActive === "true";

    const evaluation = evaluateRiderAvailability({
      availabilityStatus: storedStatus,
      capacity,
      activeLoad,
      lastLocationAt: lastLocationAtMs,
      isActive,
      nowMs
    });

    if (!evaluation.isEligibleForDispatch) {
      continue;
    }

    const riderLat = Number(meta.lat);
    const riderLng = Number(meta.lng);

    if (!Number.isFinite(riderLat) || !Number.isFinite(riderLng)) {
      continue;
    }

    eligibleRiders.push({
      riderId: candidate.riderId,
      distanceKm: candidate.distanceKm,
      lat: riderLat,
      lng: riderLng,
      lastLocationAt: new Date(lastLocationAtMs).toISOString(),
      availabilityStatus: evaluation.effectiveStatus,
      capacity,
      activeLoad
    });

    if (eligibleRiders.length >= limit) {
      break;
    }
  }

  if (expiredGeoMembers.length > 0) {
    const prunePipe = client.pipeline();
    if (prunePipe.zrem) {
      prunePipe.zrem(RIDER_GEO_KEY, ...expiredGeoMembers);
      void prunePipe.exec().catch(() => undefined);
    }
  }

  return eligibleRiders;
}
