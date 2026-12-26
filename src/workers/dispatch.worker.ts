import { Worker } from "bullmq";
import { disconnectDatabase } from "../config/database";
import { createBullMQConnection, disconnectRedis } from "../config/redis";
import {
  processDispatchJob,
  publishPendingOutboxEvents,
  type DispatchDependencies
} from "../modules/dispatch/dispatch.service";
import {
  closeDispatchQueues,
  DISPATCH_QUEUE_NAME,
  type DispatchJobData
} from "../queues/dispatch.queue";
import { startOfferTimeoutWorker } from "./offer-timeout.worker";

const OUTBOX_POLL_INTERVAL_MS = 2000;

export function startDispatchWorkers(deps: DispatchDependencies = {}) {
  const dispatchWorkerConnection = createBullMQConnection("dispatch-worker");

  const dispatchWorker = new Worker<DispatchJobData>(
    DISPATCH_QUEUE_NAME,
    async (job) => {
      return processDispatchJob(job.data, deps);
    },
    {
      connection: dispatchWorkerConnection,
      concurrency: 5
    }
  );

  dispatchWorker.on("failed", (job, err) => {
    console.error(
      `[DISPATCH-WORKER] Job ${job?.id ?? "unknown"} failed: ${err.message}`
    );
  });

  const offerTimeoutHandle = startOfferTimeoutWorker(deps);

  let isPolling = false;
  const outboxTimer = setInterval(() => {
    if (isPolling) {
      return;
    }
    isPolling = true;
    void publishPendingOutboxEvents(25, deps.scheduleDispatch)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`[OUTBOX] Relay poll failed: ${message}`);
      })
      .finally(() => {
        isPolling = false;
      });
  }, OUTBOX_POLL_INTERVAL_MS);
  outboxTimer.unref();

  const close = async (): Promise<void> => {
    clearInterval(outboxTimer);
    await Promise.allSettled([
      dispatchWorker.close(),
      offerTimeoutHandle.close()
    ]);
    await dispatchWorkerConnection
      .quit()
      .catch(() => dispatchWorkerConnection.disconnect());
  };

  return {
    dispatchWorker,
    offerTimeoutWorker: offerTimeoutHandle.worker,
    close
  };
}

if (require.main === module) {
  console.log("Starting Tomato Live dispatch & offer-timeout workers...");
  const runtime = startDispatchWorkers();

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Worker received ${signal}. Shutting down gracefully...`);

    void (async () => {
      await runtime.close();
      await closeDispatchQueues();
      await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
      console.log("Workers stopped cleanly.");
      process.exit(0);
    })();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
