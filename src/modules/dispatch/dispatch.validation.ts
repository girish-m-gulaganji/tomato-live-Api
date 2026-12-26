import { z } from "zod";

export const riderOffersParamSchema = z.object({
  id: z.string().uuid("Rider ID must be a valid UUID")
});

export const riderOfferActionParamSchema = z.object({
  id: z.string().uuid("Rider ID must be a valid UUID"),
  offerId: z.string().uuid("Offer ID must be a valid UUID")
});
