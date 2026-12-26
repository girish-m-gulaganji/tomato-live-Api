import { z } from "zod";

export const riderIdParamSchema = z.object({
  id: z.string().uuid("Rider ID must be a valid UUID")
});

export const updateRiderLocationSchema = z
  .object({
    lat: z
      .number({
        required_error: "lat is required",
        invalid_type_error: "lat must be a number"
      })
      .finite("lat must be a finite number")
      .min(-90, "lat must be between -90 and 90")
      .max(90, "lat must be between -90 and 90"),
    lng: z
      .number({
        required_error: "lng is required",
        invalid_type_error: "lng must be a number"
      })
      .finite("lng must be a finite number")
      .min(-180, "lng must be between -180 and 180")
      .max(180, "lng must be between -180 and 180")
  })
  .strict();

export type UpdateRiderLocationInput = z.infer<typeof updateRiderLocationSchema>;
