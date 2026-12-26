import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware";
import * as trackingController from "./tracking.controller";

const trackingRouter = Router();

trackingRouter.get("/:id/track", authenticate, trackingController.trackOrder);

export default trackingRouter;
