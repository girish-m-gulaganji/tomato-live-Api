import express, { Express, NextFunction, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { openApiSpec } from "./config/swagger";
import healthRouter from "./routes/health.routes";
import authRouter from "./modules/auth/auth.routes";
import ordersRouter from "./modules/orders/orders.routes";
import restaurantsRouter from "./modules/restaurants/restaurants.routes";
import trackingRouter from "./modules/tracking/tracking.routes";
import ridersRouter from "./modules/riders/riders.routes";
import dispatchRouter from "./modules/dispatch/dispatch.routes";
import paymentsRouter from "./modules/payments/payment.routes";
import supportRouter from "./modules/support/support.routes";
import evalRouter from "./modules/eval/eval.routes";
import { notFoundMiddleware } from "./middleware/not-found.middleware";
import { errorMiddleware } from "./middleware/error.middleware";

export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors());

  // Mount payment webhook BEFORE global express.json() so HMAC verifies exact raw bytes.
  app.use("/api/payments", paymentsRouter);

  app.use(express.json({ limit: "1mb" }));
  app.use(
    morgan(env.NODE_ENV === "production" ? "combined" : "dev", {
      skip: () => env.NODE_ENV === "test"
    })
  );

  app.get("/", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "Tomato Live API is running",
      docs: "/docs",
      health: "/api/health/ready"
    });
  });

  app.get(["/docs.json", "/api/docs.json"], (_req, res) => {
    res.status(200).json(openApiSpec);
  });
  app.use(
    ["/docs", "/api/docs"],
    (_req: Request, res: Response, next: NextFunction) => {
      // Remove the strict global CSP so Swagger UI's inline bootstrap scripts execute cleanly.
      res.removeHeader("Content-Security-Policy");
      next();
    },
    swaggerUi.serve,
    swaggerUi.setup(openApiSpec)
  );

  app.use("/api/health", healthRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/restaurants", restaurantsRouter);
  app.use("/api/orders", ordersRouter);
  app.use("/api/orders", trackingRouter);
  app.use("/api/riders", ridersRouter);
  app.use("/api/riders", dispatchRouter);
  app.use("/api/support", supportRouter);
  app.use("/api/eval", evalRouter);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}

const app = createApp();

export default app;
