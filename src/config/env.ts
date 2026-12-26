import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const DEV_FALLBACK_JWT_SECRET = "dev-only-jwt-secret-change-in-production";

const booleanStringSchema = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

const jwtExpiresInSchema = z
  .string()
  .trim()
  .default("1h")
  .refine((value) => /^\d+(?:ms|s|m|h|d|w|y)?$/.test(value), {
    message: "JWT_EXPIRES_IN must be a valid duration (e.g. 15m, 1h, 7d, or seconds)"
  });

const envSchema = z
  .object({
    PORT: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().min(1).max(65535).default(5000)
    ),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().trim().default(""),
    REDIS_URL: z.string().trim().default(""),
    JWT_SECRET: z.string().trim().default(""),
    JWT_EXPIRES_IN: jwtExpiresInSchema,
    PAYMENT_WEBHOOK_SECRET: z.string().trim().default(""),
    PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().positive().max(3600).default(300)
    ),
    DISPATCH_RADIUS_KM: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().positive().max(100).default(5)
    ),
    OFFER_TIMEOUT_SECONDS: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().positive().max(300).default(30)
    ),
    AVERAGE_RIDER_SPEED_KMH: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().positive().max(120).default(25)
    ),
    AI_PROVIDER: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.enum(["none", "openai", "gemini"]).default("none")
    ),
    AI_API_KEY: z.string().trim().default(""),
    AI_MODEL: z.string().trim().default(""),
    AI_TIMEOUT_MS: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().positive().max(30000).default(8000)
    ),
    EVAL_ENABLED: booleanStringSchema
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV !== "production") {
      return;
    }

    if (!data.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required in production"
      });
    }

    if (!data.REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["REDIS_URL"],
        message: "REDIS_URL is required in production"
      });
    }

    if (
      !data.JWT_SECRET ||
      data.JWT_SECRET.length < 16 ||
      data.JWT_SECRET === "replace-with-a-long-random-secret" ||
      data.JWT_SECRET === DEV_FALLBACK_JWT_SECRET
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_SECRET"],
        message: "JWT_SECRET must be set to a strong secret (at least 16 characters) in production"
      });
    }

    if (!data.PAYMENT_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PAYMENT_WEBHOOK_SECRET"],
        message: "PAYMENT_WEBHOOK_SECRET is required in production"
      });
    }
  });

export type Env = Readonly<{
  PORT: number;
  NODE_ENV: "development" | "test" | "production";
  DATABASE_URL: string;
  REDIS_URL: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  PAYMENT_WEBHOOK_SECRET: string;
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: number;
  DISPATCH_RADIUS_KM: number;
  OFFER_TIMEOUT_SECONDS: number;
  AVERAGE_RIDER_SPEED_KMH: number;
  AI_PROVIDER: "none" | "openai" | "gemini";
  AI_API_KEY: string;
  AI_MODEL: string;
  AI_TIMEOUT_MS: number;
  EVAL_ENABLED: boolean;
}>;

export function parseEnv(rawEnv: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const formattedIssues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n");

    throw new Error(`Invalid environment configuration:\n${formattedIssues}`);
  }

  return Object.freeze({
    PORT: result.data.PORT,
    NODE_ENV: result.data.NODE_ENV,
    DATABASE_URL: result.data.DATABASE_URL,
    REDIS_URL: result.data.REDIS_URL,
    JWT_SECRET: result.data.JWT_SECRET || DEV_FALLBACK_JWT_SECRET,
    JWT_EXPIRES_IN: result.data.JWT_EXPIRES_IN,
    PAYMENT_WEBHOOK_SECRET: result.data.PAYMENT_WEBHOOK_SECRET || "whsec_aiopen_r2_test",
    PAYMENT_WEBHOOK_TOLERANCE_SECONDS: result.data.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    DISPATCH_RADIUS_KM: result.data.DISPATCH_RADIUS_KM,
    OFFER_TIMEOUT_SECONDS: result.data.OFFER_TIMEOUT_SECONDS,
    AVERAGE_RIDER_SPEED_KMH: result.data.AVERAGE_RIDER_SPEED_KMH,
    AI_PROVIDER: result.data.AI_PROVIDER,
    AI_API_KEY: result.data.AI_API_KEY,
    AI_MODEL: result.data.AI_MODEL,
    AI_TIMEOUT_MS: result.data.AI_TIMEOUT_MS,
    EVAL_ENABLED: result.data.EVAL_ENABLED
  });
}

export const env: Env = parseEnv(process.env);
