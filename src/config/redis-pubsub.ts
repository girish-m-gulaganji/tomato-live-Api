import type Redis from "ioredis";
import { env } from "./env";
import { createBullMQConnection } from "./redis";
import type { TrackingEvent } from "../modules/tracking/tracking.types";

export type TrackingEventListener = (event: TrackingEvent) => void;

export function orderTrackingChannel(orderId: string): string {
  return `order:${orderId}:tracking`;
}

class RedisPubSubManager {
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private readonly listeners = new Map<string, Set<TrackingEventListener>>();
  private messageHandlerAttached = false;

  private getPublisher(): Redis {
    if (!this.publisher) {
      this.publisher = createBullMQConnection("pubsub-pub");
    }
    return this.publisher;
  }

  private getSubscriber(): Redis {
    if (!this.subscriber) {
      this.subscriber = createBullMQConnection("pubsub-sub");
      this.messageHandlerAttached = false;
    }

    if (!this.messageHandlerAttached) {
      this.subscriber.on("message", (channel: string, rawMessage: string) => {
        const channelListeners = this.listeners.get(channel);
        if (!channelListeners || channelListeners.size === 0) {
          return;
        }

        let parsed: TrackingEvent;
        try {
          parsed = JSON.parse(rawMessage) as TrackingEvent;
        } catch {
          return;
        }

        for (const listener of channelListeners) {
          try {
            listener(parsed);
          } catch {
            // Isolate listener errors so other subscribers continue receiving updates.
          }
        }
      });
      this.messageHandlerAttached = true;
    }

    return this.subscriber;
  }

  async publish(orderId: string, event: TrackingEvent): Promise<boolean> {
    if (env.NODE_ENV === "test" && !process.env.ENABLE_REDIS_PUBSUB_IN_TEST) {
      return false;
    }

    try {
      const pub = this.getPublisher();
      if (pub.status === "wait") {
        await pub.connect();
      }
      if (pub.status !== "ready") {
        return false;
      }

      const channel = orderTrackingChannel(orderId);
      await pub.publish(channel, JSON.stringify(event));
      return true;
    } catch {
      return false;
    }
  }

  async subscribe(
    orderId: string,
    listener: TrackingEventListener
  ): Promise<() => Promise<void>> {
    const channel = orderTrackingChannel(orderId);
    let channelListeners = this.listeners.get(channel);
    const needsRedisSubscribe = !channelListeners || channelListeners.size === 0;

    if (!channelListeners) {
      channelListeners = new Set();
      this.listeners.set(channel, channelListeners);
    }
    channelListeners.add(listener);

    if (needsRedisSubscribe && !(env.NODE_ENV === "test" && !process.env.ENABLE_REDIS_PUBSUB_IN_TEST)) {
      try {
        const sub = this.getSubscriber();
        if (sub.status === "wait") {
          await sub.connect();
        }
        if (sub.status === "ready") {
          await sub.subscribe(channel);
        }
      } catch {
        // Subscription will be skipped if Redis is currently unreachable; initial snapshot still served.
      }
    }

    let unsubscribed = false;
    return async () => {
      if (unsubscribed) {
        return;
      }
      unsubscribed = true;

      const active = this.listeners.get(channel);
      if (!active) {
        return;
      }

      active.delete(listener);
      if (active.size === 0) {
        this.listeners.delete(channel);
        if (this.subscriber && this.subscriber.status === "ready") {
          await this.subscriber.unsubscribe(channel).catch(() => undefined);
        }
      }
    };
  }

  async close(): Promise<void> {
    this.listeners.clear();

    const tasks: Array<Promise<unknown>> = [];
    if (this.subscriber) {
      const sub = this.subscriber;
      this.subscriber = null;
      this.messageHandlerAttached = false;
      tasks.push(sub.quit().catch(() => sub.disconnect()));
    }
    if (this.publisher) {
      const pub = this.publisher;
      this.publisher = null;
      tasks.push(pub.quit().catch(() => pub.disconnect()));
    }

    await Promise.allSettled(tasks);
  }
}

export const redisPubSub = new RedisPubSubManager();

export async function publishTrackingEvent(
  orderId: string,
  event: TrackingEvent
): Promise<boolean> {
  return redisPubSub.publish(orderId, event);
}

export async function subscribeToOrderTracking(
  orderId: string,
  listener: TrackingEventListener
): Promise<() => Promise<void>> {
  return redisPubSub.subscribe(orderId, listener);
}

export async function closeRedisPubSub(): Promise<void> {
  await redisPubSub.close();
}
