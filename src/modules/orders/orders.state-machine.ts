import { OrderStatus, UserRole } from "@prisma/client";
import { ApiError } from "../../utils/api-error";

const ALLOWED_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  [OrderStatus.PLACED]: [OrderStatus.ACCEPTED, OrderStatus.CANCELLED],
  [OrderStatus.ACCEPTED]: [OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.READY]: [OrderStatus.PICKED_UP, OrderStatus.CANCELLED],
  [OrderStatus.PICKED_UP]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: []
};

const ROLE_ALLOWED_TARGET_STATUSES: Readonly<Record<UserRole, readonly OrderStatus[]>> = {
  [UserRole.CUSTOMER]: [OrderStatus.CANCELLED],
  [UserRole.RESTAURANT]: [OrderStatus.ACCEPTED, OrderStatus.READY],
  [UserRole.RIDER]: [OrderStatus.PICKED_UP, OrderStatus.DELIVERED],
  [UserRole.ADMIN]: [
    OrderStatus.ACCEPTED,
    OrderStatus.READY,
    OrderStatus.PICKED_UP,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED
  ]
};

export interface TransitionValidationInput {
  role: UserRole;
  currentStatus: OrderStatus;
  targetStatus: OrderStatus;
  hasSucceededPayment: boolean;
}

export function isRoleAllowedForTargetStatus(
  role: UserRole,
  targetStatus: OrderStatus
): boolean {
  return ROLE_ALLOWED_TARGET_STATUSES[role].includes(targetStatus);
}

export function isValidStatusTransition(
  currentStatus: OrderStatus,
  targetStatus: OrderStatus
): boolean {
  return ALLOWED_TRANSITIONS[currentStatus].includes(targetStatus);
}

export function assertValidStatusTransition(input: TransitionValidationInput): void {
  const { role, currentStatus, targetStatus, hasSucceededPayment } = input;

  if (!isRoleAllowedForTargetStatus(role, targetStatus)) {
    throw ApiError.forbidden(
      `Role ${role} is not permitted to transition an order to ${targetStatus}`
    );
  }

  if (currentStatus === targetStatus) {
    throw ApiError.conflict(`Order is already in ${currentStatus} status`);
  }

  if (!isValidStatusTransition(currentStatus, targetStatus)) {
    throw ApiError.conflict(
      `Invalid order status transition from ${currentStatus} to ${targetStatus}`
    );
  }

  if (
    role === UserRole.CUSTOMER &&
    targetStatus === OrderStatus.CANCELLED &&
    currentStatus !== OrderStatus.PLACED
  ) {
    throw ApiError.conflict(
      `Order cannot be cancelled by customer while in ${currentStatus} status`
    );
  }

  if (targetStatus === OrderStatus.ACCEPTED && !hasSucceededPayment) {
    throw ApiError.conflict("Order cannot be accepted until payment succeeds");
  }
}
