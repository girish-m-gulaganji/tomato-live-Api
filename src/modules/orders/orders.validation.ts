import { OrderStatus, Prisma } from "@prisma/client";
import { z } from "zod";

const MONEY_STRING_REGEX = /^\d+(?:\.\d{1,2})?$/;

const moneySchema = z
  .union([z.number(), z.string()])
  .transform((value, ctx): string => {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "unitPrice must be a non-negative finite number"
        });
        return z.NEVER;
      }

      const decimal = new Prisma.Decimal(value);
      if (decimal.decimalPlaces() > 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "unitPrice must have at most 2 decimal places"
        });
        return z.NEVER;
      }

      return decimal.toFixed(2);
    }

    const trimmed = value.trim();
    if (!MONEY_STRING_REGEX.test(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "unitPrice must be a non-negative decimal with at most 2 decimal places"
      });
      return z.NEVER;
    }

    return new Prisma.Decimal(trimmed).toFixed(2);
  });

export const idempotencyKeyHeaderSchema = z
  .string({
    required_error: "Idempotency-Key header is required",
    invalid_type_error: "Idempotency-Key header must be a string"
  })
  .trim()
  .min(1, "Idempotency-Key header cannot be empty")
  .max(255, "Idempotency-Key header must be at most 255 characters");

export const orderIdParamSchema = z.object({
  id: z.string().uuid("Order ID must be a valid UUID")
});

export const orderItemInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Item name is required")
      .max(150, "Item name must be at most 150 characters"),
    quantity: z
      .number()
      .int("Item quantity must be an integer")
      .positive("Item quantity must be greater than zero")
      .max(1000, "Item quantity must be at most 1000"),
    unitPrice: moneySchema
  })
  .strict();

export const deliveryLocationSchema = z
  .object({
    lat: z
      .number()
      .finite("deliveryLocation.lat must be a finite number")
      .min(-90, "deliveryLocation.lat must be between -90 and 90")
      .max(90, "deliveryLocation.lat must be between -90 and 90"),
    lng: z
      .number()
      .finite("deliveryLocation.lng must be a finite number")
      .min(-180, "deliveryLocation.lng must be between -180 and 180")
      .max(180, "deliveryLocation.lng must be between -180 and 180")
  })
  .strict();

export const createOrderSchema = z
  .object({
    restaurantId: z.string().uuid("restaurantId must be a valid UUID"),
    deliveryLocation: deliveryLocationSchema.optional(),
    items: z
      .array(orderItemInputSchema)
      .min(1, "Order must contain at least one item")
      .max(100, "Order cannot contain more than 100 items")
  })
  .strict();

export const updateOrderStatusSchema = z
  .object({
    status: z.nativeEnum(OrderStatus, {
      errorMap: () => ({
        message:
          "Status must be one of: PLACED, ACCEPTED, READY, PICKED_UP, DELIVERED, CANCELLED"
      })
    })
  })
  .strict();

export type OrderItemInput = z.infer<typeof orderItemInputSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
