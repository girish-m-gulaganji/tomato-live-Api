import { Prisma } from "@prisma/client";
import { z } from "zod";

const MONEY_STRING_REGEX = /^\d+(?:\.\d{1,2})?$/;

const paymentAmountSchema = z
  .union([z.number(), z.string()])
  .transform((value, ctx): string => {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "amount must be a non-negative finite number"
        });
        return z.NEVER;
      }

      const decimal = new Prisma.Decimal(value);
      if (decimal.decimalPlaces() > 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "amount must have at most 2 decimal places"
        });
        return z.NEVER;
      }

      return decimal.toFixed(2);
    }

    const trimmed = value.trim();
    if (!MONEY_STRING_REGEX.test(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "amount must be a non-negative decimal with at most 2 decimal places"
      });
      return z.NEVER;
    }

    return new Prisma.Decimal(trimmed).toFixed(2);
  });

export const paymentWebhookSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1, "Event id is required")
      .max(255, "Event id must be at most 255 characters"),
    type: z.enum(["payment.succeeded"], {
      errorMap: () => ({ message: "Unsupported webhook event type" })
    }),
    data: z
      .object({
        order_id: z.string().uuid("data.order_id must be a valid UUID"),
        amount: paymentAmountSchema
      })
      .strict()
  })
  .strict();

export type PaymentWebhookPayload = z.infer<typeof paymentWebhookSchema>;
