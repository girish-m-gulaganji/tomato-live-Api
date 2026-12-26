import { OrderStatus, PaymentStatus, UserRole } from "@prisma/client";
import { env } from "../../config/env";
import { createAiProvider, type AiProvider } from "../../providers/ai.provider";
import type { AuthenticatedUser } from "../../types/express";
import { ApiError } from "../../utils/api-error";
import type { RedisGeoClient } from "../riders/rider-location.service";
import type { DelayThresholds } from "./delay.service";
import { SUPPORT_SYSTEM_PROMPT } from "./support.prompts";
import { createBoundSupportTools, SUPPORT_TOOL_DEFINITIONS } from "./support.tools";
import type {
  DelayInformationToolResult,
  OrderDetailsToolResult,
  RiderTrackingToolResult,
  SupportAskResponse
} from "./support.types";

const MAX_TOOL_ITERATIONS = 4;

export interface AskSupportDependencies {
  aiProvider?: AiProvider | null;
  redisClient?: RedisGeoClient;
  timeoutMs?: number;
  maxIterations?: number;
  nowMs?: number;
  thresholds?: DelayThresholds;
}

function isDelayQuestion(question: string): boolean {
  return /\b(late|delay|delayed|slow|taking so long|why.*not|stuck)\b/i.test(question);
}

function buildDeterministicAnswer(
  question: string,
  order: OrderDetailsToolResult,
  tracking: RiderTrackingToolResult,
  delay: DelayInformationToolResult
): string {
  const askingDelay = isDelayQuestion(question);

  if (order.status === OrderStatus.DELIVERED) {
    return "Your order has been delivered.";
  }

  if (order.status === OrderStatus.CANCELLED) {
    return "Your order has been cancelled.";
  }

  if (order.status === OrderStatus.PLACED) {
    if (order.paymentStatus !== PaymentStatus.SUCCEEDED) {
      return "Your order has been placed, but payment has not succeeded yet. The restaurant can accept it once payment is confirmed.";
    }
    if (askingDelay && delay.delayReason === "RESTAURANT_PREPARATION") {
      return `${delay.explanation} Your payment is confirmed and we are waiting for the restaurant to accept the order.`;
    }
    return "Your payment is confirmed and your order is waiting for the restaurant to accept it.";
  }

  if (order.status === OrderStatus.ACCEPTED) {
    if (askingDelay && delay.delayReason === "RESTAURANT_PREPARATION") {
      return delay.explanation;
    }
    return "Your order has been accepted and is being prepared by the restaurant. An ETA is not available yet.";
  }

  if (order.status === OrderStatus.READY) {
    if (!tracking.riderAssigned) {
      return askingDelay
        ? "Your order is ready and waiting for an available rider to be assigned. An ETA is currently unavailable."
        : "Your order is ready for pickup. A rider has not been assigned yet, so an ETA is currently unavailable.";
    }

    if (tracking.riderLocationStale) {
      return "Your order is ready and a rider is assigned, but their live location is currently stale (over 60 seconds old). An ETA is temporarily unavailable.";
    }

    if (tracking.etaMinutes !== null) {
      return `Your order is ready and a rider is assigned to pick it up. Estimated arrival time at the restaurant is ${tracking.etaMinutes} minute${tracking.etaMinutes === 1 ? "" : "s"}.`;
    }

    return "Your order is ready and a rider is assigned. An ETA is currently unavailable.";
  }

  // PICKED_UP
  if (tracking.riderLocationStale) {
    return "Your order has been picked up, but the rider's live location is currently stale (over 60 seconds old). An ETA is temporarily unavailable.";
  }

  if (askingDelay && delay.delayReason === "RIDER_TRAVEL") {
    return tracking.etaMinutes !== null
      ? `${delay.explanation} Estimated arrival time is ${tracking.etaMinutes} minute${tracking.etaMinutes === 1 ? "" : "s"}.`
      : `${delay.explanation} An ETA is currently unavailable.`;
  }

  if (askingDelay && delay.delayReason === "UNKNOWN") {
    return tracking.etaMinutes !== null
      ? `Your order is on the way with an estimated arrival time of ${tracking.etaMinutes} minute${tracking.etaMinutes === 1 ? "" : "s"}. The exact cause of any delay is currently unknown.`
      : "Your order is on the way, though an ETA is currently unavailable and the exact cause of any delay is currently unknown.";
  }

  if (tracking.etaMinutes !== null) {
    return `Your order is on the way. The estimated arrival time is ${tracking.etaMinutes} minute${tracking.etaMinutes === 1 ? "" : "s"}.`;
  }

  return "Your order has been picked up and is on the way. An ETA is currently unavailable.";
}

export async function askSupport(
  orderId: string,
  question: string,
  actor: AuthenticatedUser,
  deps: AskSupportDependencies = {}
): Promise<SupportAskResponse> {
  if (actor.role !== UserRole.CUSTOMER) {
    throw ApiError.forbidden("Only CUSTOMER accounts can use customer support");
  }

  const tools = createBoundSupportTools(orderId, actor.id, {
    redisClient: deps.redisClient,
    nowMs: deps.nowMs,
    thresholds: deps.thresholds
  });

  // Always ground structured response fields in real PostgreSQL + tracking data.
  const orderDetails = await tools.getOrderDetails();
  const riderTracking = await tools.getRiderTracking();
  const delayInfo = await tools.getDelayInformation();

  const askingDelay = isDelayQuestion(question);
  const effectiveDelayReason =
    askingDelay ||
    delayInfo.delayReason === "PAYMENT_PENDING" ||
    delayInfo.delayReason === "LOCATION_STALE" ||
    delayInfo.delayReason === "WAITING_FOR_RIDER"
      ? delayInfo.delayReason
      : null;

  const baseResponse = {
    order_id: orderDetails.orderId,
    status: orderDetails.status,
    eta_minutes: riderTracking.etaMinutes,
    delay_reason: effectiveDelayReason
  };

  const provider =
    deps.aiProvider !== undefined ? deps.aiProvider : createAiProvider();

  if (!provider) {
    return {
      ...baseResponse,
      answer: buildDeterministicAnswer(question, orderDetails, riderTracking, delayInfo),
      source: "order_tracking"
    };
  }

  try {
    const answer = await provider.generateWithTools({
      systemPrompt: SUPPORT_SYSTEM_PROMPT,
      userQuestion: question,
      tools: SUPPORT_TOOL_DEFINITIONS,
      executeTool: tools.executeTool,
      timeoutMs: deps.timeoutMs ?? env.AI_TIMEOUT_MS,
      maxIterations: deps.maxIterations ?? MAX_TOOL_ITERATIONS
    });

    if (!answer.trim()) {
      throw new Error("Empty AI response");
    }

    return {
      ...baseResponse,
      answer: answer.trim(),
      source: "ai_tool_calling"
    };
  } catch {
    return {
      ...baseResponse,
      answer: buildDeterministicAnswer(question, orderDetails, riderTracking, delayInfo),
      source: "deterministic_fallback"
    };
  }
}
