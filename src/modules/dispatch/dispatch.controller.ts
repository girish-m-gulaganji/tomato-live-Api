import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../../utils/api-error";
import { sendSuccess } from "../../utils/api-response";
import * as dispatchService from "./dispatch.service";
import {
  riderOfferActionParamSchema,
  riderOffersParamSchema
} from "./dispatch.validation";

export async function getRiderOffers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id } = riderOffersParamSchema.parse(req.params);
    const result = await dispatchService.getPendingOffersForRider(id, req.user);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function acceptOffer(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id, offerId } = riderOfferActionParamSchema.parse(req.params);
    const result = await dispatchService.acceptOffer(id, offerId, req.user);

    sendSuccess(
      res,
      result,
      result.alreadyAccepted ? "Offer was already accepted" : "Offer accepted and order assigned",
      200
    );
  } catch (error) {
    next(error);
  }
}

export async function rejectOffer(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { id, offerId } = riderOfferActionParamSchema.parse(req.params);
    const result = await dispatchService.rejectOffer(id, offerId, req.user);

    sendSuccess(res, result, "Offer rejected successfully", 200);
  } catch (error) {
    next(error);
  }
}
