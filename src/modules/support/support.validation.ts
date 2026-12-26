import { z } from "zod";

export const supportAskSchema = z
  .object({
    order_id: z.string().uuid("order_id must be a valid UUID"),
    question: z
      .string()
      .trim()
      .min(2, "question must be at least 2 characters")
      .max(500, "question must be at most 500 characters")
  })
  .strict();

export type SupportAskInput = z.infer<typeof supportAskSchema>;
