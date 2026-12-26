import type { UserRole } from "@prisma/client";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ApiError } from "../utils/api-error";
import { verifyAccessToken } from "../utils/jwt";

function extractBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw ApiError.unauthorized("Missing Authorization header");
  }

  const parts = authorizationHeader.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer" || !parts[1].trim()) {
    throw ApiError.unauthorized("Malformed Authorization header. Expected format: Bearer <token>");
  }

  return parts[1].trim();
}

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractBearerToken(req.headers.authorization);
    req.user = verifyAccessToken(token);
    next();
  } catch (error) {
    next(error);
  }
}

export function authorizeRoles(...allowedRoles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(ApiError.unauthorized("Authentication required"));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(ApiError.forbidden("You do not have permission to access this resource"));
      return;
    }

    next();
  };
}
