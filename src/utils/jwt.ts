import { UserRole } from "@prisma/client";
import jwt, { JsonWebTokenError, NotBeforeError, SignOptions, TokenExpiredError } from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import type { AuthenticatedUser } from "../types/express";
import { ApiError } from "./api-error";

const JWT_ALGORITHM = "HS256";

const accessTokenClaimsSchema = z.object({
  sub: z.string().uuid(),
  role: z.nativeEnum(UserRole)
});

export interface AccessTokenInput {
  userId: string;
  role: UserRole;
}

export function signAccessToken(
  input: AccessTokenInput,
  expiresIn: SignOptions["expiresIn"] = env.JWT_EXPIRES_IN as SignOptions["expiresIn"]
): string {
  return jwt.sign(
    {
      sub: input.userId,
      role: input.role
    },
    env.JWT_SECRET,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn
    }
  );
}

export function verifyAccessToken(token: string): AuthenticatedUser {
  let decoded: string | jwt.JwtPayload;

  try {
    decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: [JWT_ALGORITHM]
    });
  } catch (error) {
    if (error instanceof TokenExpiredError) {
      throw ApiError.unauthorized("Authentication token has expired");
    }
    if (error instanceof NotBeforeError || error instanceof JsonWebTokenError) {
      throw ApiError.unauthorized("Invalid authentication token");
    }
    throw ApiError.unauthorized("Invalid authentication token");
  }

  if (typeof decoded === "string") {
    throw ApiError.unauthorized("Invalid authentication token");
  }

  const parsedClaims = accessTokenClaimsSchema.safeParse(decoded);
  if (!parsedClaims.success) {
    throw ApiError.unauthorized("Invalid authentication token claims");
  }

  return {
    id: parsedClaims.data.sub,
    role: parsedClaims.data.role
  };
}
