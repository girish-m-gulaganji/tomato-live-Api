import { env } from "./config/env";
import { disconnectDatabase } from "./config/database";
import { disconnectRedis } from "./config/redis";
import { closeRedisPubSub } from "./config/redis-pubsub";
import { closeAllTrackingStreams } from "./modules/tracking/tracking.service";
import app from "./app";

const SHUTDOWN_TIMEOUT_MS = 10_000;

const server = app.listen(env.PORT, () => {
  console.log(`Tomato Live API server running on port ${env.PORT} (${env.NODE_ENV})`);
});

let isShuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`Received ${signal}. Starting graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error("Graceful shutdown timed out. Forcing exit.");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  server.close((err) => {
    void (async () => {
      closeAllTrackingStreams();
      await Promise.allSettled([
        disconnectDatabase(),
        closeRedisPubSub(),
        disconnectRedis()
      ]);
      clearTimeout(forceExitTimer);

      if (err) {
        console.error("Error while closing HTTP server:", err.message);
        process.exit(1);
      }

      console.log("HTTP server closed cleanly.");
      process.exit(0);
    })();
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
