import { OrderStatus, PaymentStatus } from "@prisma/client";
import type { DelayReason } from "./support.types";

export interface DelayThresholds {
  restaurantPrepMinutes: number;
  waitingForRiderMinutes: number;
  riderTravelMinutes: number;
}

export const DEFAULT_DELAY_THRESHOLDS: DelayThresholds = {
  restaurantPrepMinutes: 20,
  waitingForRiderMinutes: 5,
  riderTravelMinutes: 25
};

export interface DelayClassificationInput {
  status: OrderStatus;
  paymentStatus: PaymentStatus | "UNPAID";
  riderAssigned: boolean;
  riderLocationStale: boolean;
  dispatchAttempts: number;
  createdAt: Date;
  statusHistory: Array<{
    previousStatus: OrderStatus | null;
    newStatus: OrderStatus;
    changedAt: Date;
  }>;
  thresholds?: DelayThresholds;
  nowMs?: number;
}

export interface DelayClassificationResult {
  stageDurationsMinutes: Record<string, number>;
  delayReason: DelayReason | null;
  explanation: string;
}

export function computeStageDurationsMinutes(
  statusHistory: DelayClassificationInput["statusHistory"],
  createdAt: Date,
  currentStatus: OrderStatus,
  nowMs: number
): Record<string, number> {
  const durationsMs: Record<string, number> = {};
  const sorted = [...statusHistory].sort(
    (a, b) => a.changedAt.getTime() - b.changedAt.getTime()
  );

  if (sorted.length === 0) {
    durationsMs[currentStatus] = Math.max(0, nowMs - createdAt.getTime());
  } else {
    for (let i = 0; i < sorted.length; i += 1) {
      const entry = sorted[i];
      const stageStartMs = entry.changedAt.getTime();
      const stageEndMs =
        i + 1 < sorted.length
          ? sorted[i + 1].changedAt.getTime()
          : currentStatus === OrderStatus.DELIVERED || currentStatus === OrderStatus.CANCELLED
            ? stageStartMs
            : nowMs;

      const elapsedMs = Math.max(0, stageEndMs - stageStartMs);
      durationsMs[entry.newStatus] = (durationsMs[entry.newStatus] ?? 0) + elapsedMs;
    }
  }

  const durationsMinutes: Record<string, number> = {};
  for (const [stage, ms] of Object.entries(durationsMs)) {
    durationsMinutes[stage] = Math.round(ms / 60_000);
  }
  return durationsMinutes;
}

export function classifyOrderDelay(
  input: DelayClassificationInput
): DelayClassificationResult {
  const nowMs = input.nowMs ?? Date.now();
  const thresholds = input.thresholds ?? DEFAULT_DELAY_THRESHOLDS;
  const stageDurationsMinutes = computeStageDurationsMinutes(
    input.statusHistory,
    input.createdAt,
    input.status,
    nowMs
  );

  if (input.status === OrderStatus.DELIVERED) {
    return {
      stageDurationsMinutes,
      delayReason: null,
      explanation: "Your order has been delivered."
    };
  }

  if (input.status === OrderStatus.CANCELLED) {
    return {
      stageDurationsMinutes,
      delayReason: null,
      explanation: "Your order has been cancelled."
    };
  }

  if (input.status === OrderStatus.PLACED && input.paymentStatus !== PaymentStatus.SUCCEEDED) {
    return {
      stageDurationsMinutes,
      delayReason: "PAYMENT_PENDING",
      explanation:
        "Payment has not succeeded yet, so the restaurant cannot accept the order."
    };
  }

  if (
    input.status === OrderStatus.READY &&
    !input.riderAssigned &&
    ((stageDurationsMinutes.READY ?? 0) >= thresholds.waitingForRiderMinutes ||
      input.dispatchAttempts >= 1)
  ) {
    return {
      stageDurationsMinutes,
      delayReason: "WAITING_FOR_RIDER",
      explanation:
        "Your order is ready and waiting for an available rider to be assigned."
    };
  }

  if (input.riderAssigned && input.riderLocationStale) {
    return {
      stageDurationsMinutes,
      delayReason: "LOCATION_STALE",
      explanation:
        "A rider is assigned, but their live location has not updated in the last 60 seconds, so a live ETA is temporarily unavailable."
    };
  }

  if (
    (input.status === OrderStatus.PLACED && input.paymentStatus === PaymentStatus.SUCCEEDED) ||
    input.status === OrderStatus.ACCEPTED
  ) {
    const prepMinutes =
      (stageDurationsMinutes.PLACED ?? 0) + (stageDurationsMinutes.ACCEPTED ?? 0);
    if (prepMinutes >= thresholds.restaurantPrepMinutes) {
      return {
        stageDurationsMinutes,
        delayReason: "RESTAURANT_PREPARATION",
        explanation: `Your order has spent ${prepMinutes} minutes in restaurant confirmation and preparation.`
      };
    }
  }

  if (
    input.status === OrderStatus.PICKED_UP &&
    (stageDurationsMinutes.PICKED_UP ?? 0) >= thresholds.riderTravelMinutes
  ) {
    return {
      stageDurationsMinutes,
      delayReason: "RIDER_TRAVEL",
      explanation: `Your order has been in transit for ${stageDurationsMinutes.PICKED_UP ?? 0} minutes.`
    };
  }

  return {
    stageDurationsMinutes,
    delayReason: "UNKNOWN",
    explanation:
      "No specific delay cause is recorded in the order timeline at this time."
  };
}
