import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../../utils/api-error";
import { sendSuccess } from "../../utils/api-response";
import { processPaymentWebhook } from "./webhook.service";

export async function handlePaymentWebhook(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!Buffer.isBuffer(req.body)) {
      throw ApiError.validationError("Raw JSON request body is required");
    }

    const rawBody = req.body.toString("utf8");
    const signatureHeader = req.header("X-Signature");

    const result = await processPaymentWebhook(rawBody, signatureHeader);

    sendSuccess(
      res,
      result,
      result.duplicate
        ? "Webhook event already processed"
        : "Payment webhook processed successfully",
      200
    );
  } catch (error) {
    next(error);
  }
}
