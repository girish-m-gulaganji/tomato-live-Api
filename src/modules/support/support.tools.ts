import { PaymentStatus } from "@prisma/client";
import { prisma } from "../../config/database";
import { ApiError } from "../../utils/api-error";
import { buildTrackingPayload } from "../tracking/tracking.service";
import type { RedisGeoClient } from "../riders/rider-location.service";
import { classifyOrderDelay, type DelayThresholds } from "./delay.service";
import type {
  DelayInformationToolResult,
  OrderDetailsToolResult,
  RiderTrackingToolResult,
  SupportToolName,
  ToolDefinition
} from "./support.types";

export const SUPPORT_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "get_order_details",
    description:
      "Returns the authenticated customer's order status, creation time, status history, and payment status.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "get_rider_tracking",
    description:
      "Returns whether a rider is assigned, live location freshness, estimated arrival time in minutes, and current delivery status.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "get_delay_information",
    description:
      "Returns time spent in each order stage, dispatch attempts, rider assignment status, and evidence-based delay classification.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  }
];

function resolveLatestPaymentStatus(
  payments: Array<{ status: PaymentStatus }>
): PaymentStatus | "UNPAID" {
  if (payments.some((payment) => payment.status === PaymentStatus.SUCCEEDED)) {
    return PaymentStatus.SUCCEEDED;
  }
  return payments[0]?.status ?? "UNPAID";
}

export interface BoundSupportTools {
  getOrderDetails: () => Promise<OrderDetailsToolResult>;
  getRiderTracking: () => Promise<RiderTrackingToolResult>;
  getDelayInformation: () => Promise<DelayInformationToolResult>;
  executeTool: (name: string) => Promise<unknown>;
}

export function createBoundSupportTools(
  orderId: string,
  authenticatedCustomerId: string,
  options?: {
    redisClient?: RedisGeoClient;
    nowMs?: number;
    thresholds?: DelayThresholds;
  }
): BoundSupportTools {
  const loadOwnedOrder = async () => {
    // Ownership is strictly bound to the verified JWT customer ID; the model can never override it.
    const order = await prisma.order.findFirst({
      where: {
        id: orderId,
        customerId: authenticatedCustomerId
      },
      select: {
        id: true,
        status: true,
        dispatchAttempts: true,
        riderId: true,
        createdAt: true,
        updatedAt: true,
        payments: {
          select: { status: true },
          orderBy: { createdAt: "desc" }
        },
        statusHistory: {
          select: {
            previousStatus: true,
            newStatus: true,
            changedAt: true
          },
          orderBy: { changedAt: "asc" }
        }
      }
    });

    if (!order) {
      throw ApiError.notFound("Order not found");
    }

    return order;
  };

  const getOrderDetails = async (): Promise<OrderDetailsToolResult> => {
    const order = await loadOwnedOrder();
    return {
      orderId: order.id,
      status: order.status,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      paymentStatus: resolveLatestPaymentStatus(order.payments),
      statusHistory: order.statusHistory.map((entry) => ({
        previousStatus: entry.previousStatus,
        newStatus: entry.newStatus,
        changedAt: entry.changedAt.toISOString()
      }))
    };
  };

  const getRiderTracking = async (): Promise<RiderTrackingToolResult> => {
    await loadOwnedOrder();
    const tracking = await buildTrackingPayload(orderId, {
      redisClient: options?.redisClient,
      nowMs: options?.nowMs
    });
    if (!tracking) {
      throw ApiError.notFound("Order not found");
    }

    return {
      orderId: tracking.orderId,
      status: tracking.status,
      riderAssigned: tracking.rider !== null,
      riderLocationStale: tracking.rider ? tracking.rider.isStale : false,
      lastLocationAt: tracking.rider ? tracking.rider.lastLocationAt : null,
      etaMinutes: tracking.etaMinutes,
      etaDistanceKm: tracking.etaDistanceKm,
      etaIsEstimate: true
    };
  };

  const getDelayInformation = async (): Promise<DelayInformationToolResult> => {
    const order = await loadOwnedOrder();
    const tracking = await buildTrackingPayload(orderId, {
      redisClient: options?.redisClient,
      nowMs: options?.nowMs
    });
    const paymentStatus = resolveLatestPaymentStatus(order.payments);
    const riderAssigned = order.riderId !== null;
    const riderLocationStale = tracking?.rider ? tracking.rider.isStale : false;

    const classification = classifyOrderDelay({
      status: order.status,
      paymentStatus,
      riderAssigned,
      riderLocationStale,
      dispatchAttempts: order.dispatchAttempts,
      createdAt: order.createdAt,
      statusHistory: order.statusHistory,
      thresholds: options?.thresholds,
      nowMs: options?.nowMs
    });

    return {
      orderId: order.id,
      status: order.status,
      stageDurationsMinutes: classification.stageDurationsMinutes,
      dispatchAttempts: order.dispatchAttempts,
      riderAssigned,
      paymentStatus,
      delayReason: classification.delayReason,
      explanation: classification.explanation
    };
  };

  const executeTool = async (name: string): Promise<unknown> => {
    const toolName = name as SupportToolName;
    switch (toolName) {
      case "get_order_details":
        return getOrderDetails();
      case "get_rider_tracking":
        return getRiderTracking();
      case "get_delay_information":
        return getDelayInformation();
      default:
        throw ApiError.forbidden(`Tool "${name}" is not allowed`);
    }
  };

  return {
    getOrderDetails,
    getRiderTracking,
    getDelayInformation,
    executeTool
  };
}
