import { RiderAvailability } from "@prisma/client";
import { ApiError } from "../../utils/api-error";

export const RIDER_GEO_KEY = "riders:locations";
export const RIDER_ONLINE_WINDOW_MS = 60_000;
export const RIDER_META_TTL_SECONDS = 120;
export const RIDER_DB_SYNC_INTERVAL_MS = 15_000;

export function riderMetaKey(riderId: string): string {
  return `riders:meta:${riderId}`;
}

export function riderLastPingKey(riderId: string): string {
  return `riders:ping:${riderId}`;
}

export interface RiderAvailabilityInput {
  availabilityStatus: RiderAvailability;
  capacity: number;
  activeLoad: number;
  lastLocationAt: Date | number | null;
  isActive?: boolean;
  nowMs?: number;
}

export interface RiderAvailabilityEvaluation {
  isOnline: boolean;
  isAtCapacity: boolean;
  isActive: boolean;
  isEligibleForDispatch: boolean;
  effectiveStatus: RiderAvailability;
}

export function isRiderOnline(
  lastLocationAt: Date | number | null,
  nowMs: number = Date.now()
): boolean {
  if (lastLocationAt === null) {
    return false;
  }

  const lastPingMs =
    lastLocationAt instanceof Date ? lastLocationAt.getTime() : lastLocationAt;

  if (!Number.isFinite(lastPingMs)) {
    return false;
  }

  const ageMs = nowMs - lastPingMs;
  return ageMs >= 0 && ageMs <= RIDER_ONLINE_WINDOW_MS;
}

export function isRiderAtCapacity(capacity: number, activeLoad: number): boolean {
  return capacity <= 0 || activeLoad >= capacity;
}

export function evaluateRiderAvailability(
  input: RiderAvailabilityInput
): RiderAvailabilityEvaluation {
  const nowMs = input.nowMs ?? Date.now();
  const isActive =
    input.isActive !== undefined
      ? input.isActive
      : input.availabilityStatus !== RiderAvailability.OFFLINE;
  const isOnline = isRiderOnline(input.lastLocationAt, nowMs);
  const atCapacity = isRiderAtCapacity(input.capacity, input.activeLoad);

  if (!isActive || !isOnline || input.availabilityStatus === RiderAvailability.OFFLINE) {
    return {
      isOnline,
      isAtCapacity: atCapacity,
      isActive,
      isEligibleForDispatch: false,
      effectiveStatus: RiderAvailability.OFFLINE
    };
  }

  if (atCapacity || input.availabilityStatus === RiderAvailability.BUSY) {
    return {
      isOnline,
      isAtCapacity: atCapacity,
      isActive,
      isEligibleForDispatch: false,
      effectiveStatus: RiderAvailability.BUSY
    };
  }

  return {
    isOnline: true,
    isAtCapacity: false,
    isActive: true,
    isEligibleForDispatch: true,
    effectiveStatus: RiderAvailability.AVAILABLE
  };
}

export function assertRiderCanAcceptLoad(capacity: number, activeLoad: number): void {
  if (isRiderAtCapacity(capacity, activeLoad)) {
    throw ApiError.conflict("Rider has reached maximum delivery capacity");
  }
}
