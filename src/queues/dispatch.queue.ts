import { Queue } from "bullmq";
import { createBullMQConnection } from "../config/redis";

export const DISPATCH_QUEUE_NAME = "dispatch-orders";
export const OFFER_TIMEOUT_QUEUE_NAME = "offer-timeouts";

export interface DispatchJobData {
  orderId: string;
  cycle: number;
  attempt: number;
}

export interface OfferTimeoutJobData {
  offerId: string;
  orderId: string;
  cycle: number;
}

const dispatchQueueConnection = createBullMQConnection("dispatch-queue");
const offerTimeoutQueueConnection = createBullMQConnection("offer-timeout-queue");

export const dispatchQueue = new Queue<DispatchJobData>(DISPATCH_QUEUE_NAME, {
  connection: dispatchQueueConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 2000
    },
    removeOnComplete: 1000,
    removeOnFail: 5000
  }
});

export const offerTimeoutQueue = new Queue<OfferTimeoutJobData>(OFFER_TIMEOUT_QUEUE_NAME, {
  connection: offerTimeoutQueueConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 1000
    },
    removeOnComplete: 1000,
    removeOnFail: 5000
  }
});

export function buildDispatchJobId(orderId: string, cycle: number, attempt: number): string {
  return `dispatch-${orderId}-c${cycle}-a${attempt}`;
}

export function buildOfferTimeoutJobId(offerId: string): string {
  return `offer-timeout-${offerId}`;
}

export async function enqueueDispatchJob(
  data: DispatchJobData,
  delayMs = 0
): Promise<string> {
  const jobId = buildDispatchJobId(data.orderId, data.cycle, data.attempt);

  await dispatchQueue.add("dispatch-order", data, {
    jobId,
    delay: Math.max(0, delayMs)
  });

  return jobId;
}

export async function enqueueOfferTimeoutJob(
  data: OfferTimeoutJobData,
  delayMs: number
): Promise<string> {
  const jobId = buildOfferTimeoutJobId(data.offerId);

  await offerTimeoutQueue.add("expire-offer", data, {
    jobId,
    delay: Math.max(0, delayMs)
  });

  return jobId;
}

export async function closeDispatchQueues(): Promise<void> {
  await Promise.allSettled([
    dispatchQueue.close(),
    offerTimeoutQueue.close()
  ]);
  await Promise.allSettled([
    dispatchQueueConnection.quit().catch(() => dispatchQueueConnection.disconnect()),
    offerTimeoutQueueConnection.quit().catch(() => offerTimeoutQueueConnection.disconnect())
  ]);
}
