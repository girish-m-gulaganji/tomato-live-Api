export type ErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INTERNAL_SERVER_ERROR"
  | (string & {});

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details: unknown[];
  public readonly isOperational: boolean;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    details: unknown[] = [],
    isOperational = true
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = isOperational;
    Object.setPrototypeOf(this, new.target.prototype);
    Error.captureStackTrace(this, this.constructor);
  }

  static badRequest(message = "Bad request", details: unknown[] = []): ApiError {
    return new ApiError(400, "BAD_REQUEST", message, details);
  }

  static validationError(message = "Invalid request", details: unknown[] = []): ApiError {
    return new ApiError(400, "VALIDATION_ERROR", message, details);
  }

  static unauthorized(message = "Authentication required", details: unknown[] = []): ApiError {
    return new ApiError(401, "UNAUTHORIZED", message, details);
  }

  static forbidden(message = "Insufficient permissions", details: unknown[] = []): ApiError {
    return new ApiError(403, "FORBIDDEN", message, details);
  }

  static notFound(message = "Resource not found", details: unknown[] = []): ApiError {
    return new ApiError(404, "NOT_FOUND", message, details);
  }

  static conflict(message = "Resource conflict", details: unknown[] = []): ApiError {
    return new ApiError(409, "CONFLICT", message, details);
  }

  static internal(message = "Internal server error", details: unknown[] = []): ApiError {
    return new ApiError(500, "INTERNAL_SERVER_ERROR", message, details, false);
  }
}
