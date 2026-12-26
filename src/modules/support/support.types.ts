import type { OrderStatus, PaymentStatus } from "@prisma/client";

export type DelayReason =
  | "PAYMENT_PENDING"
  | "RESTAURANT_PREPARATION"
  | "WAITING_FOR_RIDER"
  | "RIDER_TRAVEL"
  | "LOCATION_STALE"
  | "UNKNOWN";

export type SupportSource =
  | "order_tracking"
  | "ai_tool_calling"
  | "deterministic_fallback";

export interface SupportAskResponse {
  order_id: string;
  answer: string;
  status: OrderStatus;
  eta_minutes: number | null;
  delay_reason: DelayReason | null;
  source: SupportSource;
}

export interface OrderDetailsToolResult {
  orderId: string;
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
  paymentStatus: PaymentStatus | "UNPAID";
  statusHistory: Array<{
    previousStatus: OrderStatus | null;
    newStatus: OrderStatus;
    changedAt: string;
  }>;
}

export interface RiderTrackingToolResult {
  orderId: string;
  status: OrderStatus;
  riderAssigned: boolean;
  riderLocationStale: boolean;
  lastLocationAt: string | null;
  etaMinutes: number | null;
  etaDistanceKm: number | null;
  etaIsEstimate: true;
}

export interface DelayInformationToolResult {
  orderId: string;
  status: OrderStatus;
  stageDurationsMinutes: Record<string, number>;
  dispatchAttempts: number;
  riderAssigned: boolean;
  paymentStatus: PaymentStatus | "UNPAID";
  delayReason: DelayReason | null;
  explanation: string;
}

export type SupportToolName =
  | "get_order_details"
  | "get_rider_tracking"
  | "get_delay_information";

export interface ToolDefinition {
  name: SupportToolName;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, never>;
    additionalProperties: false;
  };
}
