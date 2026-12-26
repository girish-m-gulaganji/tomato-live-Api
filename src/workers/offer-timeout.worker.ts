import { Worker } from "bullmq";
import { createBullMQConnection } from "../config/redis";
import {
  processOfferTimeoutJob,
  type DispatchDependencies
} from "../modules/dispatch/dispatch.service";
import {
  OFFER_TIMEOUT_QUEUE_NAME,
  type OfferTimeoutJobData
} from "../queues/dispatch.queue";

export function startOfferTimeoutWorker(deps: DispatchDependencies = {}) {
  const connection = createBullMQConnection("offer-timeout-worker");

  const worker = new Worker<OfferTimeoutJobData>(
    OFFER_TIMEOUT_QUEUE_NAME,
    async (job) => {
      return processOfferTimeoutJob(job.data, deps);
    },
    {
      connection,
      concurrency: 5
    }
  );

  worker.on("failed", (job, err) => {
    console.error(
      `[OFFER-TIMEOUT-WORKER] Job ${job?.id ?? "unknown"} failed: ${err.message}`
    );
  });

  const close = async (): Promise<void> => {
    await worker.close();
    await connection.quit().catch(() => connection.disconnect());
  };

  return { worker, close };
}
