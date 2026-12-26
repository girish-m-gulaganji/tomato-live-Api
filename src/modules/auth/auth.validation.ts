import { UserRole } from "@prisma/client";
import { z } from "zod";

export const publicRegisterRoles = [
  UserRole.CUSTOMER,
  UserRole.RESTAURANT,
  UserRole.RIDER
] as const;

export const registerSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Name must be at least 2 characters")
      .max(100, "Name must be at most 100 characters"),
    email: z
      .string()
      .trim()
      .email("Valid email is required")
      .max(255, "Email must be at most 255 characters")
      .transform((value) => value.toLowerCase()),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
    role: z.enum(publicRegisterRoles, {
      errorMap: () => ({
        message: "Role must be one of: CUSTOMER, RESTAURANT, RIDER"
      })
    })
  })
  .strict();

export const loginSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email("Valid email is required")
      .transform((value) => value.toLowerCase()),
    password: z
      .string()
      .min(1, "Password is required")
      .max(128, "Password must be at most 128 characters")
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
