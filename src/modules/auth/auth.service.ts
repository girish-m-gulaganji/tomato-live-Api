import { Prisma, UserRole } from "@prisma/client";
import { prisma } from "../../config/database";
import { env } from "../../config/env";
import { ApiError } from "../../utils/api-error";
import { signAccessToken } from "../../utils/jwt";
import { hashPassword, verifyPassword } from "../../utils/password";
import type { LoginInput, RegisterInput } from "./auth.validation";

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: Date;
  updatedAt: Date;
}

export interface CurrentUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface RegisterResult {
  user: SafeUser;
  profileProvisioningRequired: boolean;
}

export interface LoginResult {
  accessToken: string;
  expiresIn: string;
  user: SafeUser;
}

const safeUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
  updatedAt: true
} as const;

// Dummy bcrypt hash used when an email is not found so login timing remains consistent.
const DUMMY_PASSWORD_HASH = "$2a$10$CwTycUXWue0Thq9StjUM0uJ8u1uC5/x2lC2w6P4F5p5j9W4V2Z9xK";

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export async function register(input: RegisterInput): Promise<RegisterResult> {
  const normalizedEmail = input.email.trim().toLowerCase();

  // Defense-in-depth: never allow public registration as ADMIN even if called directly.
  if ((input.role as UserRole) === UserRole.ADMIN) {
    throw ApiError.forbidden("Public registration as ADMIN is not allowed");
  }

  const existingUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true }
  });

  if (existingUser) {
    throw ApiError.conflict("Email is already registered");
  }

  const passwordHash = await hashPassword(input.password);

  let user: SafeUser;
  try {
    user = await prisma.user.create({
      data: {
        name: input.name,
        email: normalizedEmail,
        passwordHash,
        role: input.role
      },
      select: safeUserSelect
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw ApiError.conflict("Email is already registered");
    }
    throw error;
  }

  // RESTAURANT and RIDER domain profiles are intentionally not created here;
  // they must be created through a trusted provisioning flow with complete data.
  return {
    user,
    profileProvisioningRequired: input.role !== UserRole.CUSTOMER
  };
}

export async function login(input: LoginInput): Promise<LoginResult> {
  const normalizedEmail = input.email.trim().toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: {
      ...safeUserSelect,
      passwordHash: true
    }
  });

  if (!user) {
    await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
    throw ApiError.unauthorized("Invalid email or password");
  }

  const isPasswordValid = await verifyPassword(input.password, user.passwordHash);
  if (!isPasswordValid) {
    throw ApiError.unauthorized("Invalid email or password");
  }

  const accessToken = signAccessToken({
    userId: user.id,
    role: user.role
  });

  const safeUser: SafeUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt
  };

  return {
    accessToken,
    expiresIn: env.JWT_EXPIRES_IN,
    user: safeUser
  };
}

export async function getCurrentUser(userId: string): Promise<CurrentUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true
    }
  });

  if (!user) {
    throw ApiError.unauthorized("Authenticated user not found");
  }

  return user;
}
