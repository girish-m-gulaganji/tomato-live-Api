import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCheckDatabaseHealth, mockCheckRedisHealth } = vi.hoisted(() => ({
  mockCheckDatabaseHealth: vi.fn<() => Promise<boolean>>(),
  mockCheckRedisHealth: vi.fn<() => Promise<boolean>>()
}));

vi.mock("../src/config/database", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/config/database")>();
  return {
    ...original,
    checkDatabaseHealth: mockCheckDatabaseHealth
  };
});

vi.mock("../src/config/redis", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/config/redis")>();
  return {
    ...original,
    checkRedisHealth: mockCheckRedisHealth
  };
});

import { z } from "zod";
import app from "../src/app";
import { errorMiddleware } from "../src/middleware/error.middleware";
import { notFoundMiddleware } from "../src/middleware/not-found.middleware";
import { ApiError } from "../src/utils/api-error";

describe("Health endpoints", () => {
  beforeEach(() => {
    mockCheckDatabaseHealth.mockReset();
    mockCheckRedisHealth.mockReset();
  });

  it("GET /api/health returns HTTP 200 with success=true and expected message", async () => {
    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.message).toBe("Tomato Live API is running");
    expect(typeof response.body.timestamp).toBe("string");
    expect(Number.isNaN(Date.parse(response.body.timestamp))).toBe(false);
  });

  it("GET /api/health/ready returns HTTP 200 when PostgreSQL and Redis are connected", async () => {
    mockCheckDatabaseHealth.mockResolvedValueOnce(true);
    mockCheckRedisHealth.mockResolvedValueOnce(true);

    const response = await request(app).get("/api/health/ready");

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.message).toBe("Tomato Live API is ready");
    expect(response.body.data.status).toBe("ready");
    expect(response.body.data.checks).toEqual({
      application: "ready",
      database: "connected",
      redis: "connected"
    });
  });

  it("GET /api/health/ready returns HTTP 503 when Redis is disconnected", async () => {
    mockCheckDatabaseHealth.mockResolvedValueOnce(true);
    mockCheckRedisHealth.mockResolvedValueOnce(false);

    const response = await request(app).get("/api/health/ready");

    expect(response.status).toBe(503);
    expect(response.body.data.status).toBe("not_ready");
    expect(response.body.data.checks).toEqual({
      application: "ready",
      database: "connected",
      redis: "disconnected"
    });
  });
});

describe("Error handling and standard error responses", () => {
  it("returns HTTP 404 with standard error format for unknown routes", async () => {
    const response = await request(app).get("/api/does-not-exist");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "NOT_FOUND",
        message: "Route not found: GET /api/does-not-exist",
        details: []
      }
    });
    expect(response.body.stack).toBeUndefined();
  });

  it("returns HTTP 400 VALIDATION_ERROR for malformed JSON bodies", async () => {
    const response = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{invalid-json");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid JSON payload",
        details: []
      }
    });
  });

  it("formats ZodError, ApiError, and unexpected errors consistently without stack traces", async () => {
    const testApp = express();

    testApp.get("/test/zod", (_req, _res, next) => {
      const schema = z.object({ email: z.string().email() });
      const result = schema.safeParse({ email: "not-an-email" });
      if (!result.success) {
        next(result.error);
        return;
      }
      next();
    });

    testApp.get("/test/api-error", (_req, _res, next) => {
      next(ApiError.validationError("Invalid request", [{ field: "qty", message: "Must be positive" }]));
    });

    testApp.get("/test/internal", () => {
      throw new Error("Sensitive internal failure details");
    });

    testApp.use(notFoundMiddleware);
    testApp.use(errorMiddleware);

    const zodRes = await request(testApp).get("/test/zod");
    expect(zodRes.status).toBe(400);
    expect(zodRes.body.success).toBe(false);
    expect(zodRes.body.error.code).toBe("VALIDATION_ERROR");
    expect(zodRes.body.error.message).toBe("Invalid request");
    expect(zodRes.body.error.details).toEqual([
      { field: "email", message: "Invalid email" }
    ]);

    const apiRes = await request(testApp).get("/test/api-error");
    expect(apiRes.status).toBe(400);
    expect(apiRes.body).toEqual({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid request",
        details: [{ field: "qty", message: "Must be positive" }]
      }
    });

    const internalRes = await request(testApp).get("/test/internal");
    expect(internalRes.status).toBe(500);
    expect(internalRes.body).toEqual({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal server error",
        details: []
      }
    });
    expect(JSON.stringify(internalRes.body)).not.toContain("Sensitive internal failure details");
    expect(internalRes.body.stack).toBeUndefined();
  });
});
