import type { OrderStatus } from "@prisma/client";

export type TrackingEventType =
  | "tracking.snapshot"
  | "rider.location"
  | "order.status"
  | "rider.assigned"
  | "tracking.completed";

export interface TrackingRiderPayload {
  id: string;
  lat: number | null;
  lng: number | null;
  isStale: boolean;
  lastLocationAt: string | null;
}

export interface TrackingPayload {
  orderId: string;
  status: OrderStatus;
  rider: TrackingRiderPayload | null;
  etaMinutes: number | null;
  etaDistanceKm: number | null;
  etaIsEstimate: true;
  updatedAt: string;
}

export interface TrackingEvent {
  type: TrackingEventType;
  data: TrackingPayload;
}
