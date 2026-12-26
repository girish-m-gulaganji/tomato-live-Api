import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../../utils/api-error";
import { sendSuccess } from "../../utils/api-response";
import * as riderLocationService from "./rider-location.service";
import { riderIdParamSchema, updateRiderLocationSchema } from "./riders.validation";

export async function updateLocation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id } = riderIdParamSchema.parse(req.params);
    const { lat, lng } = updateRiderLocationSchema.parse(req.body);

    const result = await riderLocationService.updateRiderLocation(id, lat, lng, req.user);
    sendSuccess(res, result, "Rider location updated successfully", 200);
  } catch (error) {
    next(error);
  }
}
