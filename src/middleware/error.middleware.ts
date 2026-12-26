import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { env } from "../config/env";
import { ApiError } from "../utils/api-error";
import { sendError } from "../utils/api-response";

interface JsonParseError extends SyntaxError {
  status?: number;
  body?: unknown;
}

function isMalformedJsonError(err: unknown): err is JsonParseError {
  return (
    err instanceof SyntaxError &&
    "status" in err &&
    (err as JsonParseError).status === 400 &&
    "body" in err
  );
}

export function errorMiddleware(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ApiError) {
    sendError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message
    }));

    sendError(res, 400, "VALIDATION_ERROR", "Invalid request", details);
    return;
  }

  if (isMalformedJsonError(err)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid JSON payload", []);
    return;
  }

  if (env.NODE_ENV !== "test") {
    const errorMessage = err instanceof Error ? err.message : "Unknown error";
    console.error(`[ERROR] Unhandled server error: ${errorMessage}`);
  }

  sendError(res, 500, "INTERNAL_SERVER_ERROR", "Internal server error", []);
}
