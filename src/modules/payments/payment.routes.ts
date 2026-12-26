import express, { Router } from "express";
import { handlePaymentWebhook } from "./payment.controller";

const paymentsRouter = Router();

// Capture exact raw request bytes strictly for HMAC verification on the webhook route.
paymentsRouter.post(
  "/webhook",
  express.raw({ type: "application/json", limit: "1mb" }),
  handlePaymentWebhook
);

export default paymentsRouter;
