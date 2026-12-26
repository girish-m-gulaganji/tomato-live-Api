import { UserRole } from "@prisma/client";
import { Router } from "express";
import { authenticate, authorizeRoles } from "../../middleware/auth.middleware";
import * as dispatchController from "./dispatch.controller";

const dispatchRouter = Router();

dispatchRouter.get(
  "/:id/offers",
  authenticate,
  authorizeRoles(UserRole.RIDER),
  dispatchController.getRiderOffers
);

dispatchRouter.post(
  "/:id/offers/:offerId/accept",
  authenticate,
  authorizeRoles(UserRole.RIDER),
  dispatchController.acceptOffer
);

dispatchRouter.post(
  "/:id/offers/:offerId/reject",
  authenticate,
  authorizeRoles(UserRole.RIDER),
  dispatchController.rejectOffer
);

export default dispatchRouter;
