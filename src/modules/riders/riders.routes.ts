import { UserRole } from "@prisma/client";
import { Router } from "express";
import { authenticate, authorizeRoles } from "../../middleware/auth.middleware";
import * as ridersController from "./riders.controller";

const ridersRouter = Router();

ridersRouter.post(
  "/:id/location",
  authenticate,
  authorizeRoles(UserRole.RIDER, UserRole.ADMIN),
  ridersController.updateLocation
);

export default ridersRouter;
