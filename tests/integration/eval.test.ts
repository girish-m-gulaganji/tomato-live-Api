import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserRole } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import app from "../../src/app";
import { prisma } from "../../src/config/database";
import { SimulationMetrics, percentile } from "../../src/simulator/metrics";
import { writeSimulationReports } from "../../src/simulator/report";
import { moveTowards, nearbyCoordinate } from "../../src/simulator/rider-movement";
import { verifyAccessToken } from "../../src/utils/jwt";

const createdUserIds: string[] = [];
const createdRestaurantIds: string[] = [];
const createdRiderIds: string[] = [];
const originalEvalEnabled = process.env.EVAL_ENABLED;

async function trackAndVerifyActors(body: {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}) {
  for (const r of body.riders) {
    createdRiderIds.push(r.id);
    const claims = verifyAccessToken(r.token);
    expect(claims.role).toBe(UserRole.RIDER);
    createdUserIds.push(claims.id);
  }
  for (const rest of body.restaurants) {
    createdRestaurantIds.push(rest.id);
    const claims = verifyAccessToken(rest.token);
    expect(claims.role).toBe(UserRole.RESTAURANT);
    createdUserIds.push(claims.id);
  }
  for (const cust of body.customers) {
    const claims = verifyAccessToken(cust.token);
    expect(claims.role).toBe(UserRole.CUSTOMER);
    expect(claims.id).toBe(cust.id);
    createdUserIds.push(cust.id);
  }
}

describe("Phase 10: Evaluation Hooks & Simulation Utilities (live PostgreSQL)", () => {
  afterEach(() => {
    if (originalEvalEnabled === undefined) {
      delete process.env.EVAL_ENABLED;
    } else {
      process.env.EVAL_ENABLED = originalEvalEnabled;
    }
  });

  afterAll(async () => {
    if (createdRiderIds.length > 0) {
      await prisma.rider.deleteMany({ where: { id: { in: createdRiderIds } } });
    }
    if (createdRestaurantIds.length > 0) {
      await prisma.restaurant.deleteMany({ where: { id: { in: createdRestaurantIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  it("returns 404 when EVAL_ENABLED is false (default)", async () => {
    process.env.EVAL_ENABLED = "false";
    const res = await request(app)
      .post("/api/eval/actors")
      .send({
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2
      });
    expect(res.status).toBe(404);
  });

  it("provisions exact actor counts, capacities, valid coordinates, and working JWTs when enabled", async () => {
    process.env.EVAL_ENABLED = "true";
    const res = await request(app)
      .post("/api/eval/actors")
      .send({
        riders: 3,
        restaurants: 2,
        customers: 4,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 3
      });

    expect(res.status).toBe(200);
    expect(res.body.riders).toHaveLength(3);
    expect(res.body.restaurants).toHaveLength(2);
    expect(res.body.customers).toHaveLength(4);
    expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    expect(res.body.riders.every((r: { capacity: number }) => r.capacity === 3)).toBe(true);

    await trackAndVerifyActors(res.body);

    // Confirm generated customer token works with GET /api/auth/me
    const meRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${res.body.customers[0].token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.role).toBe("CUSTOMER");

    // Confirm rider coordinates in DB are valid
    const dbRiders = await prisma.rider.findMany({
      where: { id: { in: res.body.riders.map((r: { id: string }) => r.id) } }
    });
    for (const rider of dbRiders) {
      const lat = Number(rider.latitude.toString());
      const lng = Number(rider.longitude.toString());
      expect(lat).toBeGreaterThanOrEqual(-90);
      expect(lat).toBeLessThanOrEqual(90);
      expect(lng).toBeGreaterThanOrEqual(-180);
      expect(lng).toBeLessThanOrEqual(180);
    }
  });

  it("rejects invalid actor counts and supports concurrent actor creation cleanly", async () => {
    process.env.EVAL_ENABLED = "true";

    const invalid = await request(app)
      .post("/api/eval/actors")
      .send({
        riders: 0,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 }
      });
    expect(invalid.status).toBe(400);

    const [batchA, batchB] = await Promise.all([
      request(app)
        .post("/api/eval/actors")
        .send({ riders: 2, restaurants: 1, customers: 2, near: { lat: 12.9716, lng: 77.5946 } }),
      request(app)
        .post("/api/eval/actors")
        .send({ riders: 2, restaurants: 1, customers: 2, near: { lat: 12.9716, lng: 77.5946 } })
    ]);
    expect(batchA.status).toBe(200);
    expect(batchB.status).toBe(200);

    await trackAndVerifyActors(batchA.body);
    await trackAndVerifyActors(batchB.body);

    const allIds = new Set([
      ...batchA.body.riders.map((r: { id: string }) => r.id),
      ...batchB.body.riders.map((r: { id: string }) => r.id)
    ]);
    expect(allIds.size).toBe(4);
  });

  it("computes smooth movement, accurate P95 metrics, and sanitized simulation reports", () => {
    const origin = { lat: 12.9716, lng: 77.5946 };
    const target = { lat: 12.9352, lng: 77.6245 };
    const step = moveTowards(origin, target, 0.25);
    expect(step.lat).toBeLessThan(origin.lat);
    expect(step.lat).toBeGreaterThan(target.lat);

    const near = nearbyCoordinate(origin, 2, 42);
    expect(near.lat).toBeGreaterThanOrEqual(-90);
    expect(near.lat).toBeLessThanOrEqual(90);

    expect(percentile([10, 20, 30, 40, 100], 95)).toBe(100);

    const metrics = new SimulationMetrics();
    metrics.totalOrdersCreated = 10;
    metrics.totalOrdersDelivered = 10;
    metrics.offersAccepted = 10;
    metrics.recordDispatchLatency(100);
    metrics.recordDispatchLatency(200);
    metrics.recordError("auth", "Bearer eyJhbGciOi.secret.token failed");

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "tomato-sim-report-"));
    try {
      const { jsonPath, markdownPath } = writeSimulationReports(
        {
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          config: {
            orders: 10,
            riders: 5,
            restaurants: 2,
            customers: 10,
            riderCapacity: 2,
            locationIntervalMs: 5000,
            concurrency: 5,
            baseUrl: "http://localhost:5000"
          },
          metrics: metrics.snapshot(),
          invariantsPassed: true
        },
        tmpDir
      );

      const jsonText = readFileSync(jsonPath, "utf8");
      const mdText = readFileSync(markdownPath, "utf8");
      expect(jsonText).not.toContain("eyJhbGciOi");
      expect(mdText).toContain("Concurrency Invariants:** PASS");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
