import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../../utils/api-error";
import { orderIdParamSchema } from "../orders/orders.validation";
import {
  getAuthorizedTrackingSnapshot,
  openOrderTrackingStream
} from "./tracking.service";

export async function trackOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const snapshot = await getAuthorizedTrackingSnapshot(id, req.user);
    const session = await openOrderTrackingStream(id, snapshot, res);

    req.on("close", () => {
      session.close();
    });
  } catch (error) {
    next(error);
  }
}
