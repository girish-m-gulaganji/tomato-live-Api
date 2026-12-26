import { randomUUID } from "node:crypto";
import { UserRole } from "@prisma/client";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: Date;
  updatedAt: Date;
}

const usersById = new Map<string, StoredUser>();
const usersByEmail = new Map<string, StoredUser>();

function applySelect(
  user: StoredUser,
  select?: Record<string, boolean>
): Partial<StoredUser> {
  if (!select) {
    return { ...user };
  }
  const picked: Partial<StoredUser> = {};
  if (select.id) picked.id = user.id;
  if (select.name) picked.name = user.name;
  if (select.email) picked.email = user.email;
  if (select.passwordHash) picked.passwordHash = user.passwordHash;
  if (select.role) picked.role = user.role;
  if (select.createdAt) picked.createdAt = user.createdAt;
  if (select.updatedAt) picked.updatedAt = user.updatedAt;
  return picked;
}

vi.mock("../src/config/database", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(
        async ({
          where,
          select
        }: {
          where: { id?: string; email?: string };
          select?: Record<string, boolean>;
        }) => {
          const user = where.email
            ? usersByEmail.get(where.email)
            : where.id
              ? usersById.get(where.id)
              : undefined;
          return user ? applySelect(user, select) : null;
        }
      ),
      create: vi.fn(
        async ({
          data,
          select
        }: {
          data: {
            name: string;
            email: string;
            passwordHash: string;
            role: UserRole;
          };
          select?: Record<string, boolean>;
        }) => {
          const now = new Date();
          const record: StoredUser = {
            id: randomUUID(),
            name: data.name,
            email: data.email,
            passwordHash: data.passwordHash,
            role: data.role,
            createdAt: now,
            updatedAt: now
          };
          usersById.set(record.id, record);
          usersByEmail.set(record.email, record);
          return applySelect(record, select);
        }
      )
    }
  },
  connectDatabase: vi.fn(),
  disconnectDatabase: vi.fn(),
  checkDatabaseHealth: vi.fn()
}));

import app from "../src/app";
import { env, parseEnv } from "../src/config/env";
import { authenticate, authorizeRoles } from "../src/middleware/auth.middleware";
import { errorMiddleware } from "../src/middleware/error.middleware";
import { notFoundMiddleware } from "../src/middleware/not-found.middleware";
import * as authService from "../src/modules/auth/auth.service";
import type { RegisterInput } from "../src/modules/auth/auth.validation";
import { signAccessToken, verifyAccessToken } from "../src/utils/jwt";
import { verifyPassword } from "../src/utils/password";

function createRbacTestApp() {
  const testApp = express();

  testApp.get("/rbac/customer", authenticate, authorizeRoles(UserRole.CUSTOMER), (_req, res) => {
    res.status(200).json({ success: true, area: "customer" });
  });
  testApp.get("/rbac/rider", authenticate, authorizeRoles(UserRole.RIDER), (_req, res) => {
    res.status(200).json({ success: true, area: "rider" });
  });
  testApp.get("/rbac/restaurant", authenticate, authorizeRoles(UserRole.RESTAURANT), (_req, res) => {
    res.status(200).json({ success: true, area: "restaurant" });
  });
  testApp.get("/rbac/admin", authenticate, authorizeRoles(UserRole.ADMIN), (_req, res) => {
    res.status(200).json({ success: true, area: "admin" });
  });

  testApp.use(notFoundMiddleware);
  testApp.use(errorMiddleware);
  return testApp;
}

describe("Phase 3: Authentication, JWT, and RBAC", () => {
  beforeEach(() => {
    usersById.clear();
    usersByEmail.clear();
  });

  it("registers a CUSTOMER, normalizes email, hashes password, and omits passwordHash", async () => {
    const plainPassword = "StrongPassword!123";
    const response = await request(app).post("/api/auth/register").send({
      name: "Alice Customer",
      email: "  Alice@Example.COM ",
      password: plainPassword,
      role: "CUSTOMER"
    });

    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data.profileProvisioningRequired).toBe(false);
    expect(response.body.data.user.email).toBe("alice@example.com");
    expect(response.body.data.user.role).toBe("CUSTOMER");
    expect(response.body.data.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toContain("passwordHash");
    expect(JSON.stringify(response.body)).not.toContain(plainPassword);

    const stored = usersByEmail.get("alice@example.com");
    expect(stored).toBeDefined();
    expect(stored?.passwordHash).not.toBe(plainPassword);
    expect(await verifyPassword(plainPassword, stored!.passwordHash)).toBe(true);
  });

  it("registers RESTAURANT and RIDER with profileProvisioningRequired=true", async () => {
    const restRes = await request(app).post("/api/auth/register").send({
      name: "Spice Owner",
      email: "owner@example.com",
      password: "StrongPassword!123",
      role: "RESTAURANT"
    });
    expect(restRes.status).toBe(201);
    expect(restRes.body.data.profileProvisioningRequired).toBe(true);
    expect(restRes.body.data.user.role).toBe("RESTAURANT");

    const riderRes = await request(app).post("/api/auth/register").send({
      name: "Rider One",
      email: "rider@example.com",
      password: "StrongPassword!123",
      role: "RIDER"
    });
    expect(riderRes.status).toBe(201);
    expect(riderRes.body.data.profileProvisioningRequired).toBe(true);
    expect(riderRes.body.data.user.role).toBe("RIDER");
  });

  it("rejects duplicate email registration with 409 CONFLICT", async () => {
    await request(app).post("/api/auth/register").send({
      name: "Alice",
      email: "dup@example.com",
      password: "StrongPassword!123",
      role: "CUSTOMER"
    });

    const dupRes = await request(app).post("/api/auth/register").send({
      name: "Alice Clone",
      email: "DUP@example.com",
      password: "AnotherPassword!123",
      role: "CUSTOMER"
    });

    expect(dupRes.status).toBe(409);
    expect(dupRes.body.success).toBe(false);
    expect(dupRes.body.error.code).toBe("CONFLICT");
  });

  it("rejects public ADMIN registration and mass assignment fields", async () => {
    const adminRes = await request(app).post("/api/auth/register").send({
      name: "Sneaky Admin",
      email: "admin-attempt@example.com",
      password: "StrongPassword!123",
      role: "ADMIN"
    });
    expect(adminRes.status).toBe(400);
    expect(adminRes.body.error.code).toBe("VALIDATION_ERROR");

    const massAssignRes = await request(app).post("/api/auth/register").send({
      name: "Mass Assign",
      email: "mass@example.com",
      password: "StrongPassword!123",
      role: "CUSTOMER",
      id: randomUUID(),
      passwordHash: "override"
    });
    expect(massAssignRes.status).toBe(400);
    expect(massAssignRes.body.error.code).toBe("VALIDATION_ERROR");

    // Defense-in-depth at service layer
    await expect(
      authService.register({
        name: "Direct Admin",
        email: "direct-admin@example.com",
        password: "StrongPassword!123",
        role: UserRole.ADMIN as RegisterInput["role"]
      })
    ).rejects.toMatchObject({ statusCode: 403, code: "FORBIDDEN" });
  });

  it("logs in successfully, returns signed JWT with userId and role, and omits passwordHash", async () => {
    await request(app).post("/api/auth/register").send({
      name: "Bob Customer",
      email: "bob@example.com",
      password: "BobPassword!123",
      role: "CUSTOMER"
    });

    const loginRes = await request(app).post("/api/auth/login").send({
      email: "BOB@example.com",
      password: "BobPassword!123"
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    expect(typeof loginRes.body.data.accessToken).toBe("string");
    expect(loginRes.body.data.expiresIn).toBe(env.JWT_EXPIRES_IN);
    expect(loginRes.body.data.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(loginRes.body)).not.toContain("passwordHash");

    const claims = verifyAccessToken(loginRes.body.data.accessToken);
    expect(claims.id).toBe(loginRes.body.data.user.id);
    expect(claims.role).toBe(UserRole.CUSTOMER);
  });

  it("rejects incorrect password and missing user with 401 UNAUTHORIZED", async () => {
    await request(app).post("/api/auth/register").send({
      name: "Charlie",
      email: "charlie@example.com",
      password: "CorrectPassword!123",
      role: "CUSTOMER"
    });

    const wrongPwd = await request(app).post("/api/auth/login").send({
      email: "charlie@example.com",
      password: "WrongPassword!123"
    });
    expect(wrongPwd.status).toBe(401);
    expect(wrongPwd.body.error.code).toBe("UNAUTHORIZED");

    const missingUser = await request(app).post("/api/auth/login").send({
      email: "nobody@example.com",
      password: "AnyPassword!123"
    });
    expect(missingUser.status).toBe(401);
    expect(missingUser.body.error.code).toBe("UNAUTHORIZED");
  });

  it("protects GET /api/auth/me and returns user profile without passwordHash", async () => {
    await request(app).post("/api/auth/register").send({
      name: "Dana",
      email: "dana@example.com",
      password: "DanaPassword!123",
      role: "CUSTOMER"
    });
    const loginRes = await request(app).post("/api/auth/login").send({
      email: "dana@example.com",
      password: "DanaPassword!123"
    });
    const token: string = loginRes.body.data.accessToken;

    const meRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.success).toBe(true);
    expect(meRes.body.data).toEqual({
      id: loginRes.body.data.user.id,
      name: "Dana",
      email: "dana@example.com",
      role: "CUSTOMER"
    });
    expect(JSON.stringify(meRes.body)).not.toContain("passwordHash");
  });

  it("rejects missing, invalid, expired, and malformed Authorization headers with 401", async () => {
    const userId = randomUUID();
    const expiredToken = jwt.sign(
      { sub: userId, role: UserRole.CUSTOMER },
      env.JWT_SECRET,
      { algorithm: "HS256", expiresIn: -10 }
    );
    const wrongSecretToken = jwt.sign(
      { sub: userId, role: UserRole.CUSTOMER },
      "completely-different-secret-value-123456",
      { algorithm: "HS256", expiresIn: "1h" }
    );

    const missingRes = await request(app).get("/api/auth/me");
    expect(missingRes.status).toBe(401);

    const malformedBasic = await request(app)
      .get("/api/auth/me")
      .set("Authorization", "Basic abc123");
    expect(malformedBasic.status).toBe(401);

    const malformedBearerOnly = await request(app)
      .get("/api/auth/me")
      .set("Authorization", "Bearer");
    expect(malformedBearerOnly.status).toBe(401);

    const malformedExtra = await request(app)
      .get("/api/auth/me")
      .set("Authorization", "Bearer token1 token2");
    expect(malformedExtra.status).toBe(401);

    const invalidRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${wrongSecretToken}`);
    expect(invalidRes.status).toBe(401);

    const expiredRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
  });

  it("enforces role-based authorization across CUSTOMER, RIDER, RESTAURANT, and ADMIN", async () => {
    const rbacApp = createRbacTestApp();

    const customerToken = signAccessToken({ userId: randomUUID(), role: UserRole.CUSTOMER });
    const riderToken = signAccessToken({ userId: randomUUID(), role: UserRole.RIDER });
    const restaurantToken = signAccessToken({ userId: randomUUID(), role: UserRole.RESTAURANT });
    const adminToken = signAccessToken({ userId: randomUUID(), role: UserRole.ADMIN });

    // Allowed access
    expect(
      (await request(rbacApp).get("/rbac/customer").set("Authorization", `Bearer ${customerToken}`)).status
    ).toBe(200);
    expect(
      (await request(rbacApp).get("/rbac/rider").set("Authorization", `Bearer ${riderToken}`)).status
    ).toBe(200);
    expect(
      (await request(rbacApp).get("/rbac/restaurant").set("Authorization", `Bearer ${restaurantToken}`)).status
    ).toBe(200);
    expect(
      (await request(rbacApp).get("/rbac/admin").set("Authorization", `Bearer ${adminToken}`)).status
    ).toBe(200);

    // Forbidden cross-role access
    const customerToRider = await request(rbacApp)
      .get("/rbac/rider")
      .set("Authorization", `Bearer ${customerToken}`);
    expect(customerToRider.status).toBe(403);
    expect(customerToRider.body.error.code).toBe("FORBIDDEN");

    const riderToAdmin = await request(rbacApp)
      .get("/rbac/admin")
      .set("Authorization", `Bearer ${riderToken}`);
    expect(riderToAdmin.status).toBe(403);
    expect(riderToAdmin.body.error.code).toBe("FORBIDDEN");

    // Verify test-only RBAC routes are NOT exposed on production app
    const prodRes = await request(app).get("/rbac/admin");
    expect(prodRes.status).toBe(404);
  });

  it("serves OpenAPI spec documenting auth routes and bearerAuth", async () => {
    const response = await request(app).get("/api/docs.json");
    expect(response.status).toBe(200);
    expect(response.body.paths["/api/auth/register"]).toBeDefined();
    expect(response.body.paths["/api/auth/login"]).toBeDefined();
    expect(response.body.paths["/api/auth/me"]).toBeDefined();
    expect(response.body.components.securitySchemes.bearerAuth).toBeDefined();
  });

  it("requires a strong JWT_SECRET in production env validation", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@localhost:5432/db",
        REDIS_URL: "redis://localhost:6379",
        JWT_SECRET: "short",
        PAYMENT_WEBHOOK_SECRET: "whsec_real"
      })
    ).toThrow(/JWT_SECRET/);
  });
});
