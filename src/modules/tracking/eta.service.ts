import { OrderStatus } from "@prisma/client";
import { env } from "../../config/env";
import { isRiderOnline } from "../riders/rider-availability.service";

const EARTH_RADIUS_KM = 6371;

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface EtaCalculationInput {
  riderLocation: Coordinates | null;
  destination: Coordinates | null;
  lastLocationAt: Date | number | null;
  speedKmh?: number;
  nowMs?: number;
}

export interface EtaCalculationResult {
  distanceKm: number | null;
  etaMinutes: number | null;
  isEstimate: true;
  isStale: boolean;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function isValidCoordinates(coords: Coordinates | null): coords is Coordinates {
  return (
    coords !== null &&
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lng) &&
    coords.lat >= -90 &&
    coords.lat <= 90 &&
    coords.lng >= -180 &&
    coords.lng <= 180
  );
}

export function haversineDistanceKm(origin: Coordinates, destination: Coordinates): number {
  const dLat = toRadians(destination.lat - origin.lat);
  const dLng = toRadians(destination.lng - origin.lng);
  const lat1 = toRadians(origin.lat);
  const lat2 = toRadians(destination.lat);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.max(0, EARTH_RADIUS_KM * c);
}

export function resolveDestinationForOrderStatus(
  status: OrderStatus,
  restaurantLocation: Coordinates,
  deliveryLocation: Coordinates | null
): Coordinates | null {
  if (status === OrderStatus.DELIVERED || status === OrderStatus.CANCELLED) {
    return null;
  }

  if (status === OrderStatus.PICKED_UP) {
    return deliveryLocation;
  }

  return restaurantLocation;
}

export function calculateEta(input: EtaCalculationInput): EtaCalculationResult {
  const speedKmh = input.speedKmh ?? env.AVERAGE_RIDER_SPEED_KMH;
  const nowMs = input.nowMs ?? Date.now();
  const online = isRiderOnline(input.lastLocationAt, nowMs);
  const isStale = !online;

  if (
    isStale ||
    !Number.isFinite(speedKmh) ||
    speedKmh <= 0 ||
    !isValidCoordinates(input.riderLocation) ||
    !isValidCoordinates(input.destination)
  ) {
    return {
      distanceKm: null,
      etaMinutes: null,
      isEstimate: true,
      isStale
    };
  }

  const distanceKm = Number(haversineDistanceKm(input.riderLocation, input.destination).toFixed(2));
  const rawMinutes = (distanceKm / speedKmh) * 60;
  const etaMinutes = rawMinutes <= 0 ? 0 : Math.max(1, Math.round(rawMinutes));

  return {
    distanceKm,
    etaMinutes,
    isEstimate: true,
    isStale: false
  };
}
