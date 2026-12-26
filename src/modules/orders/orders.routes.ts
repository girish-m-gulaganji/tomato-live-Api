import { UserRole } from "@prisma/client";
import { Router } from "express";
import { authenticate, authorizeRoles } from "../../middleware/auth.middleware";
import * as ordersController from "./orders.controller";

const ordersRouter = Router();

ordersRouter.post(
  "/",
  authenticate,
  authorizeRoles(UserRole.CUSTOMER),
  ordersController.createOrder
);

ordersRouter.get("/:id", authenticate, ordersController.getOrderById);

ordersRouter.post(
  "/:id/status",
  authenticate,
  ordersController.updateOrderStatus
);

export default ordersRouter;
