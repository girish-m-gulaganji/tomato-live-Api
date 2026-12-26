import { Router } from "express";
import { checkDatabaseHealth } from "../config/database";
import { checkRedisHealth } from "../config/redis";
import { sendSuccess } from "../utils/api-response";

const healthRouter = Router();

healthRouter.get("/", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Tomato Live API is running",
    timestamp: new Date().toISOString()
  });
});

healthRouter.get("/ready", async (_req, res) => {
  const [databaseConnected, redisConnected] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth()
  ]);

  const isReady = databaseConnected && redisConnected;

  sendSuccess(
    res,
    {
      status: isReady ? "ready" : "not_ready",
      timestamp: new Date().toISOString(),
      checks: {
        application: "ready",
        database: databaseConnected ? "connected" : "disconnected",
        redis: redisConnected ? "connected" : "disconnected"
      }
    },
    isReady ? "Tomato Live API is ready" : "Tomato Live API dependencies are not ready",
    isReady ? 200 : 503
  );
});

export default healthRouter;
