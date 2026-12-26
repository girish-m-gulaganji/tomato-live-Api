import { haversineDistanceKm, type Coordinates } from "../modules/tracking/eta.service";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function nearbyCoordinate(
  origin: Coordinates,
  maxRadiusKm: number,
  seed: number
): Coordinates {
  // Deterministic pseudo-random offset within maxRadiusKm for reproducible, non-teleporting spread.
  const angle = ((seed * 137.508) % 360) * (Math.PI / 180);
  const frac = ((Math.sin(seed * 12.9898) * 43758.5453) % 1 + 1) % 1;
  const distanceKm = Math.max(0.05, Math.sqrt(frac) * maxRadiusKm);

  const dLat = (distanceKm / 111.32) * Math.cos(angle);
  const cosLat = Math.max(0.1, Math.cos((origin.lat * Math.PI) / 180));
  const dLng = (distanceKm / (111.32 * cosLat)) * Math.sin(angle);

  return {
    lat: Number(clamp(origin.lat + dLat, -90, 90).toFixed(6)),
    lng: Number(clamp(origin.lng + dLng, -180, 180).toFixed(6))
  };
}

export function moveTowards(
  current: Coordinates,
  target: Coordinates,
  maxStepKm: number
): Coordinates {
  const remainingKm = haversineDistanceKm(current, target);
  if (remainingKm <= maxStepKm || remainingKm === 0) {
    return {
      lat: Number(clamp(target.lat, -90, 90).toFixed(6)),
      lng: Number(clamp(target.lng, -180, 180).toFixed(6))
    };
  }

  const ratio = maxStepKm / remainingKm;
  return {
    lat: Number(clamp(current.lat + (target.lat - current.lat) * ratio, -90, 90).toFixed(6)),
    lng: Number(clamp(current.lng + (target.lng - current.lng) * ratio, -180, 180).toFixed(6))
  };
}
