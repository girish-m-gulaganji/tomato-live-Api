import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../../utils/api-error";
import { sendSuccess } from "../../utils/api-response";
import * as ordersService from "./orders.service";
import {
  createOrderSchema,
  idempotencyKeyHeaderSchema,
  orderIdParamSchema,
  updateOrderStatusSchema
} from "./orders.validation";

export async function createOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const rawIdempotencyKey = req.header("Idempotency-Key");
    const idempotencyKey = idempotencyKeyHeaderSchema.parse(rawIdempotencyKey);
    const input = createOrderSchema.parse(req.body);

    const { order, idempotentReplay } = await ordersService.createOrder(
      req.user.id,
      idempotencyKey,
      input
    );

    if (idempotentReplay) {
      sendSuccess(res, order, "Order retrieved from previous idempotent request", 200);
      return;
    }

    sendSuccess(res, order, "Order created successfully", 201);
  } catch (error) {
    next(error);
  }
}

export async function getOrderById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const order = await ordersService.getOrderById(id, req.user);

    sendSuccess(res, order, "Order retrieved successfully", 200);
  } catch (error) {
    next(error);
  }
}

export async function updateOrderStatus(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const { status } = updateOrderStatusSchema.parse(req.body);
    const order = await ordersService.updateOrderStatus(id, status, req.user);

    sendSuccess(res, order, "Order status updated successfully", 200);
  } catch (error) {
    next(error);
  }
}
