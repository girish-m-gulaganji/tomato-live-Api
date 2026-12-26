import { createHash } from "node:crypto";
import {
  OfferStatus,
  OrderStatus,
  OutboxStatus,
  PaymentStatus,
  Prisma,
  RiderAvailability,
  UserRole
} from "@prisma/client";
import { prisma } from "../../config/database";
import type { AuthenticatedUser } from "../../types/express";
import { ApiError } from "../../utils/api-error";
import {
  OUTBOX_EVENT_ORDER_READY,
  publishPendingOutboxEvents,
  releaseRiderCapacityInRedis
} from "../dispatch/dispatch.service";
import { emitTrackingEventForOrder } from "../tracking/tracking.service";
import { assertValidStatusTransition } from "./orders.state-machine";
import type { CreateOrderInput, OrderItemInput } from "./orders.validation";

export interface OrderResponse {
  id: string;
  status: OrderStatus;
  total: string;
  idempotencyKey: string;
  customer: {
    id: string;
    name: string;
    email: string;
  };
  restaurant: {
    id: string;
    name: string;
    latitude: string;
    longitude: string;
    isActive: boolean;
  };
  rider: {
    id: string;
    name: string;
    availabilityStatus: RiderAvailability;
    latitude: string;
    longitude: string;
  } | null;
  items: Array<{
    id: string;
    productName: string;
    quantity: number;
    price: string;
    createdAt: Date;
  }>;
  statusHistory: Array<{
    id: string;
    previousStatus: OrderStatus | null;
    newStatus: OrderStatus;
    changedAt: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateOrderResult {
  order: OrderResponse;
  idempotentReplay: boolean;
}

const orderDetailsSelect = {
  id: true,
  customerId: true,
  restaurantId: true,
  riderId: true,
  status: true,
  total: true,
  idempotencyKey: true,
  idempotencyRequestHash: true,
  createdAt: true,
  updatedAt: true,
  customer: {
    select: {
      id: true,
      name: true,
      email: true
    }
  },
  restaurant: {
    select: {
      id: true,
      name: true,
      latitude: true,
      longitude: true,
      isActive: true,
      userId: true
    }
  },
  rider: {
    select: {
      id: true,
      userId: true,
      availabilityStatus: true,
      latitude: true,
      longitude: true,
      user: {
        select: {
          name: true
        }
      }
    }
  },
  items: {
    select: {
      id: true,
      productName: true,
      quantity: true,
      price: true,
      createdAt: true
    },
    orderBy: {
      createdAt: "asc" as const
    }
  },
  statusHistory: {
    select: {
      id: true,
      previousStatus: true,
      newStatus: true,
      changedAt: true
    },
    orderBy: {
      changedAt: "asc" as const
    }
  }
} as const;

type OrderRecord = Prisma.OrderGetPayload<{ select: typeof orderDetailsSelect }>;

function formatOrderResponse(order: OrderRecord): OrderResponse {
  return {
    id: order.id,
    status: order.status,
    total: order.total.toFixed(2),
    idempotencyKey: order.idempotencyKey,
    customer: {
      id: order.customer.id,
      name: order.customer.name,
      email: order.customer.email
    },
    restaurant: {
      id: order.restaurant.id,
      name: order.restaurant.name,
      latitude: order.restaurant.latitude.toFixed(6),
      longitude: order.restaurant.longitude.toFixed(6),
      isActive: order.restaurant.isActive
    },
    rider: order.rider
      ? {
          id: order.rider.id,
          name: order.rider.user.name,
          availabilityStatus: order.rider.availabilityStatus,
          latitude: order.rider.latitude.toFixed(6),
          longitude: order.rider.longitude.toFixed(6)
        }
      : null,
    items: order.items.map((item) => ({
      id: item.id,
      productName: item.productName,
      quantity: item.quantity,
      price: item.price.toFixed(2),
      createdAt: item.createdAt
    })),
    statusHistory: order.statusHistory.map((entry) => ({
      id: entry.id,
      previousStatus: entry.previousStatus,
      newStatus: entry.newStatus,
      changedAt: entry.changedAt
    })),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt
  };
}

function canActorAccessOrder(actor: AuthenticatedUser, order: OrderRecord): boolean {
  switch (actor.role) {
    case UserRole.ADMIN:
      return true;
    case UserRole.CUSTOMER:
      return order.customerId === actor.id;
    case UserRole.RESTAURANT:
      return order.restaurant.userId === actor.id;
    case UserRole.RIDER:
      return order.rider?.userId === actor.id;
    default:
      return false;
  }
}

export function computeCreateOrderRequestHash(input: CreateOrderInput): string {
  const canonicalPayload = {
    restaurantId: input.restaurantId,
    ...(input.deliveryLocation
      ? {
          deliveryLocation: {
            lat: input.deliveryLocation.lat.toFixed(6),
            lng: input.deliveryLocation.lng.toFixed(6)
          }
        }
      : {}),
    items: input.items.map((item) => ({
      name: item.name.trim(),
      quantity: item.quantity,
      unitPrice: new Prisma.Decimal(item.unitPrice).toFixed(2)
    }))
  };

  return createHash("sha256").update(JSON.stringify(canonicalPayload)).digest("hex");
}

export function calculateOrderTotal(items: readonly OrderItemInput[]): Prisma.Decimal {
  let total = new Prisma.Decimal(0);

  for (const item of items) {
    const unitPrice = new Prisma.Decimal(item.unitPrice);
    total = total.plus(unitPrice.times(item.quantity));
  }

  return total.toDecimalPlaces(2);
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function resolveIdempotentOrder(
  existingOrder: OrderRecord,
  requestHash: string
): CreateOrderResult {
  if (
    !existingOrder.idempotencyRequestHash ||
    existingOrder.idempotencyRequestHash !== requestHash
  ) {
    throw ApiError.conflict(
      "Idempotency-Key was already used with a different request payload"
    );
  }

  return {
    order: formatOrderResponse(existingOrder),
    idempotentReplay: true
  };
}

export async function createOrder(
  customerId: string,
  idempotencyKey: string,
  input: CreateOrderInput
): Promise<CreateOrderResult> {
  const requestHash = computeCreateOrderRequestHash(input);
  const total = calculateOrderTotal(input.items);

  const existing = await prisma.order.findUnique({
    where: {
      customerId_idempotencyKey: {
        customerId,
        idempotencyKey
      }
    },
    select: orderDetailsSelect
  });

  if (existing) {
    return resolveIdempotentOrder(existing, requestHash);
  }

  try {
    const createdOrder = await prisma.$transaction(async (tx) => {
      const restaurant = await tx.restaurant.findUnique({
        where: { id: input.restaurantId },
        select: { id: true, isActive: true }
      });

      if (!restaurant || !restaurant.isActive) {
        throw ApiError.notFound("Restaurant not found or inactive");
      }

      const order = await tx.order.create({
        data: {
          customerId,
          restaurantId: restaurant.id,
          riderId: null,
          status: OrderStatus.PLACED,
          total,
          deliveryLatitude: input.deliveryLocation
            ? new Prisma.Decimal(input.deliveryLocation.lat.toFixed(6))
            : null,
          deliveryLongitude: input.deliveryLocation
            ? new Prisma.Decimal(input.deliveryLocation.lng.toFixed(6))
            : null,
          idempotencyKey,
          idempotencyRequestHash: requestHash,
          items: {
            create: input.items.map((item) => ({
              productName: item.name,
              quantity: item.quantity,
              price: new Prisma.Decimal(item.unitPrice)
            }))
          },
          statusHistory: {
            create: {
              previousStatus: null,
              newStatus: OrderStatus.PLACED
            }
          }
        },
        select: orderDetailsSelect
      });

      return order;
    });

    return {
      order: formatOrderResponse(createdOrder),
      idempotentReplay: false
    };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const racedOrder = await prisma.order.findUnique({
        where: {
          customerId_idempotencyKey: {
            customerId,
            idempotencyKey
          }
        },
        select: orderDetailsSelect
      });

      if (racedOrder) {
        return resolveIdempotentOrder(racedOrder, requestHash);
      }
    }

    throw error;
  }
}

export async function getOrderById(
  orderId: string,
  actor: AuthenticatedUser
): Promise<OrderResponse> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: orderDetailsSelect
  });

  if (!order || !canActorAccessOrder(actor, order)) {
    throw ApiError.notFound("Order not found");
  }

  return formatOrderResponse(order);
}

export async function updateOrderStatus(
  orderId: string,
  targetStatus: OrderStatus,
  actor: AuthenticatedUser
): Promise<OrderResponse> {
  const now = new Date();

  const txOutcome = await prisma.$transaction(async (tx) => {
    // Consistent lock ordering across orders & dispatch: Order FIRST, then Rider.
    const lockedOrders = await tx.$queryRaw<
      Array<{
        id: string;
        status: OrderStatus;
        customerId: string;
        restaurantId: string;
        riderId: string | null;
        dispatchCycle: number;
        capacityReleasedAt: Date | null;
      }>
    >`
      SELECT id, status, "customerId", "restaurantId", "riderId", "dispatchCycle", "capacityReleasedAt"
      FROM orders
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `;
    const order = lockedOrders[0];

    if (!order) {
      throw ApiError.notFound("Order not found");
    }

    const [restaurant, rider, succeededPayment] = await Promise.all([
      tx.restaurant.findUnique({
        where: { id: order.restaurantId },
        select: { userId: true }
      }),
      order.riderId
        ? tx.rider.findUnique({
            where: { id: order.riderId },
            select: { id: true, userId: true }
          })
        : Promise.resolve(null),
      tx.payment.findFirst({
        where: { orderId: order.id, status: PaymentStatus.SUCCEEDED },
        select: { id: true }
      })
    ]);

    const canAccess =
      actor.role === UserRole.ADMIN ||
      (actor.role === UserRole.CUSTOMER && order.customerId === actor.id) ||
      (actor.role === UserRole.RESTAURANT && restaurant?.userId === actor.id) ||
      (actor.role === UserRole.RIDER && rider?.userId === actor.id);

    if (!canAccess) {
      throw ApiError.notFound("Order not found");
    }

    assertValidStatusTransition({
      role: actor.role,
      currentStatus: order.status,
      targetStatus,
      hasSucceededPayment: Boolean(succeededPayment)
    });

    const shouldReleaseCapacity =
      (targetStatus === OrderStatus.DELIVERED || targetStatus === OrderStatus.CANCELLED) &&
      order.riderId !== null &&
      order.capacityReleasedAt === null;

    const updated = await tx.order.updateMany({
      where: {
        id: order.id,
        status: order.status
      },
      data: {
        status: targetStatus,
        ...(shouldReleaseCapacity ? { capacityReleasedAt: now } : {})
      }
    });

    if (updated.count === 0) {
      throw ApiError.conflict(
        "Order status was modified concurrently. Please retry."
      );
    }

    let releasedRiderState: {
      riderId: string;
      activeLoad: number;
      availabilityStatus: RiderAvailability;
      capacity: number;
    } | null = null;

    if (shouldReleaseCapacity && order.riderId) {
      const lockedRiders = await tx.$queryRaw<
        Array<{
          id: string;
          capacity: number;
          activeLoad: number;
          availabilityStatus: RiderAvailability;
        }>
      >`
        SELECT id, capacity, "activeLoad", "availabilityStatus"
        FROM riders
        WHERE id = ${order.riderId}::uuid
        FOR UPDATE
      `;
      const lockedRider = lockedRiders[0];
      if (lockedRider) {
        const nextLoad = Math.max(0, lockedRider.activeLoad - 1);
        const nextAvailability =
          lockedRider.availabilityStatus === RiderAvailability.BUSY &&
          nextLoad < lockedRider.capacity
            ? RiderAvailability.AVAILABLE
            : lockedRider.availabilityStatus;

        await tx.rider.update({
          where: { id: lockedRider.id },
          data: {
            activeLoad: nextLoad,
            availabilityStatus: nextAvailability
          }
        });

        releasedRiderState = {
          riderId: lockedRider.id,
          activeLoad: nextLoad,
          availabilityStatus: nextAvailability,
          capacity: lockedRider.capacity
        };
      }
    }

    if (targetStatus === OrderStatus.CANCELLED) {
      await tx.dispatchOffer.updateMany({
        where: {
          orderId: order.id,
          status: OfferStatus.PENDING
        },
        data: {
          status: OfferStatus.CANCELLED,
          respondedAt: now
        }
      });
    }

    // Transactional outbox: durably record READY dispatch trigger in the same DB commit.
    let createdOutboxEvent = false;
    if (targetStatus === OrderStatus.READY && order.riderId === null) {
      const dedupKey = `dispatch-${order.id}-c${order.dispatchCycle}-a0`;
      await tx.outboxEvent.upsert({
        where: { dedupKey },
        update: {},
        create: {
          eventType: OUTBOX_EVENT_ORDER_READY,
          aggregateId: order.id,
          dedupKey,
          status: OutboxStatus.PENDING,
          payload: {
            orderId: order.id,
            cycle: order.dispatchCycle,
            attempt: 0
          }
        }
      });
      createdOutboxEvent = true;
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        previousStatus: order.status,
        newStatus: targetStatus
      }
    });

    const refreshed = await tx.order.findUniqueOrThrow({
      where: { id: order.id },
      select: orderDetailsSelect
    });

    return {
      order: formatOrderResponse(refreshed),
      createdOutboxEvent,
      releasedRiderState
    };
  });

  if (txOutcome.releasedRiderState) {
    await releaseRiderCapacityInRedis(
      txOutcome.releasedRiderState.riderId,
      txOutcome.releasedRiderState.activeLoad,
      txOutcome.releasedRiderState.availabilityStatus,
      txOutcome.releasedRiderState.capacity
    );
  }

  // Best-effort non-blocking dispatch publish; worker outbox relay guarantees delivery on crash/downtime.
  if (txOutcome.createdOutboxEvent) {
    void publishPendingOutboxEvents(10).catch(() => {
      // Intentionally swallowed: outbox event remains PENDING for worker relay.
    });
  }

  // Publish live tracking updates after commit (non-blocking).
  void emitTrackingEventForOrder(txOutcome.order.id, "order.status");
  if (
    targetStatus === OrderStatus.DELIVERED ||
    targetStatus === OrderStatus.CANCELLED
  ) {
    void emitTrackingEventForOrder(txOutcome.order.id, "tracking.completed");
  }

  return txOutcome.order;
}
