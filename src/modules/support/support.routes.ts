import { UserRole } from "@prisma/client";
import { Router, type NextFunction, type Request, type Response } from "express";
import { authenticate, authorizeRoles } from "../../middleware/auth.middleware";
import { ApiError } from "../../utils/api-error";
import * as supportController from "./support.controller";

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const MAX_TRACKED_CLIENTS = 10_000;

const requestBuckets = new Map<string, { count: number; resetAtMs: number }>();

function supportRateLimiter(req: Request, _res: Response, next: NextFunction): void {
  const key = req.user?.id ?? req.ip ?? "anonymous";
  const nowMs = Date.now();

  if (requestBuckets.size >= MAX_TRACKED_CLIENTS) {
    for (const [bucketKey, bucket] of requestBuckets.entries()) {
      if (bucket.resetAtMs <= nowMs) {
        requestBuckets.delete(bucketKey);
      }
    }
  }

  const existing = requestBuckets.get(key);
  if (!existing || existing.resetAtMs <= nowMs) {
    requestBuckets.set(key, { count: 1, resetAtMs: nowMs + RATE_LIMIT_WINDOW_MS });
    next();
    return;
  }

  if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
    next(new ApiError(429, "RATE_LIMIT_EXCEEDED", "Too many support requests. Please try again shortly."));
    return;
  }

  existing.count += 1;
  next();
}

const supportRouter = Router();

supportRouter.post(
  "/ask",
  authenticate,
  authorizeRoles(UserRole.CUSTOMER),
  supportRateLimiter,
  supportController.ask
);

export default supportRouter;
