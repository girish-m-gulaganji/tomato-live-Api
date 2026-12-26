import { PrismaClient } from "@prisma/client";
import { env } from "./env";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

function createPrismaClient(): PrismaClient {
  return new PrismaClient({
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"]
  });
}

export const prisma: PrismaClient = globalForPrisma.prisma ?? createPrismaClient();

if (env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

function getSafeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    // Strip any potential connection strings containing credentials before logging.
    return error.message.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "postgresql://[redacted]");
  }
  return "Unknown database error";
}

export async function connectDatabase(): Promise<void> {
  try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    console.log("PostgreSQL connection established.");
  } catch (error) {
    console.error(`Failed to connect to PostgreSQL: ${getSafeErrorMessage(error)}`);
    throw new Error("Database connection failed");
  }
}

export async function disconnectDatabase(): Promise<void> {
  try {
    await prisma.$disconnect();
  } catch (error) {
    console.error(`Error disconnecting from PostgreSQL: ${getSafeErrorMessage(error)}`);
  }
}

export async function checkDatabaseHealth(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
