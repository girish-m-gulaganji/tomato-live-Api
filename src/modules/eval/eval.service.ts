import { randomBytes, randomUUID } from "node:crypto";
import { Prisma, RiderAvailability, UserRole } from "@prisma/client";
import { prisma } from "../../config/database";
import { redis } from "../../config/redis";
import { nearbyCoordinate } from "../../simulator/rider-movement";
import { signAccessToken } from "../../utils/jwt";
import { hashPassword } from "../../utils/password";
import {
  RIDER_GEO_KEY,
  RIDER_META_TTL_SECONDS,
  riderLastPingKey,
  riderMetaKey
} from "../riders/rider-availability.service";
import type { EvalActorsInput } from "./eval.validation";

export interface EvalActorsResponse {
  riders: Array<{
    id: string;
    token: string;
    capacity: number;
  }>;
  restaurants: Array<{
    id: string;
    token: string;
  }>;
  customers: Array<{
    id: string;
    token: string;
  }>;
}

export async function generateEvalActors(
  input: EvalActorsInput
): Promise<EvalActorsResponse> {
  const runId = `eval-${randomUUID().slice(0, 8)}`;
  const randomPassword = randomBytes(24).toString("hex");
  const passwordHash = await hashPassword(randomPassword);
  const now = new Date();
  const nowMs = now.getTime();

  const created = await prisma.$transaction(async (tx) => {
    const restaurants: EvalActorsResponse["restaurants"] = [];
    for (let i = 0; i < input.restaurants; i += 1) {
      const coords = nearbyCoordinate(input.near, 1.5, i * 17 + 3);
      const user = await tx.user.create({
        data: {
          name: `Eval Restaurant ${i + 1}`,
          email: `${runId}+restaurant-${i}@tomatolive.eval`,
          passwordHash,
          role: UserRole.RESTAURANT
        },
        select: { id: true }
      });

      const restaurant = await tx.restaurant.create({
        data: {
          name: `Eval Kitchen ${runId}-${i + 1}`,
          latitude: new Prisma.Decimal(coords.lat.toFixed(6)),
          longitude: new Prisma.Decimal(coords.lng.toFixed(6)),
          isActive: true,
          userId: user.id
        },
        select: { id: true }
      });

      restaurants.push({
        id: restaurant.id,
        token: signAccessToken({ userId: user.id, role: UserRole.RESTAURANT })
      });
    }

    const riders: Array<{ id: string; token: string; capacity: number; lat: number; lng: number }> = [];
    for (let i = 0; i < input.riders; i += 1) {
      const coords = nearbyCoordinate(input.near, 2.0, i * 29 + 7);
      const user = await tx.user.create({
        data: {
          name: `Eval Rider ${i + 1}`,
          email: `${runId}+rider-${i}@tomatolive.eval`,
          passwordHash,
          role: UserRole.RIDER
        },
        select: { id: true }
      });

      const rider = await tx.rider.create({
        data: {
          userId: user.id,
          capacity: input.rider_capacity,
          activeLoad: 0,
          availabilityStatus: RiderAvailability.AVAILABLE,
          latitude: new Prisma.Decimal(coords.lat.toFixed(6)),
          longitude: new Prisma.Decimal(coords.lng.toFixed(6)),
          lastLocationAt: now
        },
        select: { id: true, capacity: true }
      });

      riders.push({
        id: rider.id,
        token: signAccessToken({ userId: user.id, role: UserRole.RIDER }),
        capacity: rider.capacity,
        lat: coords.lat,
        lng: coords.lng
      });
    }

    const customers: EvalActorsResponse["customers"] = [];
    for (let i = 0; i < input.customers; i += 1) {
      const user = await tx.user.create({
        data: {
          name: `Eval Customer ${i + 1}`,
          email: `${runId}+customer-${i}@tomatolive.eval`,
          passwordHash,
          role: UserRole.CUSTOMER
        },
        select: { id: true }
      });

      customers.push({
        id: user.id,
        token: signAccessToken({ userId: user.id, role: UserRole.CUSTOMER })
      });
    }

    return { restaurants, riders, customers };
  }, { timeout: 30_000 });

  // Best-effort seed of initial rider locations into Redis GEO (never fails DB creation).
  try {
    if (redis.status === "wait") {
      await redis.connect();
    }
    if (redis.status === "ready") {
      const pipe = redis.pipeline();
      for (const rider of created.riders) {
        pipe.geoadd(RIDER_GEO_KEY, rider.lng, rider.lat, rider.id);
        pipe.hset(riderMetaKey(rider.id), {
          riderId: rider.id,
          lat: rider.lat.toFixed(6),
          lng: rider.lng.toFixed(6),
          lastLocationAtMs: String(nowMs),
          availabilityStatus: RiderAvailability.AVAILABLE,
          capacity: String(rider.capacity),
          activeLoad: "0",
          isActive: "true"
        });
        pipe.expire(riderMetaKey(rider.id), RIDER_META_TTL_SECONDS);
        pipe.set(riderLastPingKey(rider.id), String(nowMs), "EX", RIDER_META_TTL_SECONDS);
      }
      await pipe.exec();
    }
  } catch {
    // Redis seeding is best-effort; callers can still send location pings over HTTP.
  }

  return {
    riders: created.riders.map(({ id, token, capacity }) => ({ id, token, capacity })),
    restaurants: created.restaurants,
    customers: created.customers
  };
}
