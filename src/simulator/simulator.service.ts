import { randomUUID } from "node:crypto";
import { prisma } from "../config/database";
import { env } from "../config/env";
import { generateWebhookSignatureHeader } from "../utils/webhook-signature";
import type { EvalActorsResponse } from "../modules/eval/eval.service";
import type { Coordinates } from "../modules/tracking/eta.service";
import { SimulationMetrics } from "./metrics";
import { moveTowards, nearbyCoordinate } from "./rider-movement";
import {
  writeSimulationReports,
  type SimulationConfigSummary,
  type SimulationReport
} from "./report";

export interface SimulatorOptions extends SimulationConfigSummary {
  webhookSecret?: string;
  riderSpeedKmh?: number;
  dispatchPollIntervalMs?: number;
  dispatchWaitTimeoutMs?: number;
}

const DEFAULT_ORIGIN: Coordinates = { lat: 12.9716, lng: 77.5946 };

async function timedFetch(
  metrics: SimulationMetrics,
  url: string,
  init?: RequestInit
): Promise<Response> {
  const start = Date.now();
  const res = await fetch(url, init);
  metrics.recordApiLatency(Date.now() - start);
  return res;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

export async function runDeliverySimulation(
  options: SimulatorOptions
): Promise<SimulationReport> {
  const startedAt = new Date().toISOString();
  const metrics = new SimulationMetrics();
  const webhookSecret = options.webhookSecret ?? env.PAYMENT_WEBHOOK_SECRET;
  const riderSpeedKmh = options.riderSpeedKmh ?? 25;
  const stepKmPerPing = (riderSpeedKmh * (options.locationIntervalMs / 1000)) / 3600;
  const pollIntervalMs = options.dispatchPollIntervalMs ?? 500;
  const dispatchWaitTimeoutMs = options.dispatchWaitTimeoutMs ?? 30_000;
  const baseUrl = options.baseUrl.replace(/\/$/, "");

  // 1. Generate evaluation actors via the real HTTP API
  const actorsRes = await timedFetch(metrics, `${baseUrl}/api/eval/actors`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      riders: options.riders,
      restaurants: options.restaurants,
      customers: options.customers,
      near: DEFAULT_ORIGIN,
      rider_capacity: options.riderCapacity
    })
  });

  if (!actorsRes.ok) {
    throw new Error(
      `Failed to provision actors (HTTP ${actorsRes.status}). Ensure EVAL_ENABLED=true on the running API.`
    );
  }

  const actors = (await actorsRes.json()) as EvalActorsResponse;
  const riderPositions = new Map<string, Coordinates>();
  const riderById = new Map(actors.riders.map((rider) => [rider.id, rider]));

  actors.riders.forEach((rider, i) => {
    riderPositions.set(rider.id, nearbyCoordinate(DEFAULT_ORIGIN, 1.5, i * 13 + 5));
  });

  // Periodic location ping loop keeping simulated riders online every SIM_LOCATION_INTERVAL_MS
  let stopPinging = false;
  const sendAllRiderPings = async (): Promise<void> => {
    await runWithConcurrency(actors.riders, Math.min(options.concurrency, 25), async (rider) => {
      const pos = riderPositions.get(rider.id) ?? DEFAULT_ORIGIN;
      try {
        const res = await timedFetch(metrics, `${baseUrl}/api/riders/${rider.id}/location`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${rider.token}`
          },
          body: JSON.stringify({ lat: pos.lat, lng: pos.lng })
        });
        if (res.ok) {
          metrics.totalLocationUpdates += 1;
        }
      } catch {
        // Ignore transient ping error during shutdown.
      }
    });
  };

  await sendAllRiderPings();
  const pingTimer = setInterval(() => {
    if (!stopPinging) {
      void sendAllRiderPings();
    }
  }, options.locationIntervalMs);
  pingTimer.unref();

  try {
    const orderIndices = Array.from({ length: options.orders }, (_, i) => i);

    await runWithConcurrency(orderIndices, options.concurrency, async (idx) => {
      const customer = actors.customers[idx % actors.customers.length];
      const restaurant = actors.restaurants[idx % actors.restaurants.length];
      const deliveryLocation = nearbyCoordinate(DEFAULT_ORIGIN, 3.0, idx * 31 + 11);
      const idempotencyKey = `sim-${randomUUID()}`;

      try {
        // 1. Create order
        const createRes = await timedFetch(metrics, `${baseUrl}/api/orders`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${customer.token}`,
            "Idempotency-Key": idempotencyKey
          },
          body: JSON.stringify({
            restaurantId: restaurant.id,
            deliveryLocation,
            items: [{ name: "Tomato Rice", quantity: 1, unitPrice: 120 }]
          })
        });
        if (!createRes.ok) {
          metrics.failedOrders += 1;
          metrics.recordError("create_order", `HTTP ${createRes.status}`);
          return;
        }
        const createdJson = (await createRes.json()) as { data: { id: string } };
        const orderId = createdJson.data.id;
        metrics.totalOrdersCreated += 1;

        // 2. Signed payment webhook
        const rawWebhook = JSON.stringify({
          id: `evt_sim_${randomUUID()}`,
          type: "payment.succeeded",
          data: { order_id: orderId, amount: 120 }
        });
        const sig = generateWebhookSignatureHeader(rawWebhook, webhookSecret);
        const payRes = await timedFetch(metrics, `${baseUrl}/api/payments/webhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Signature": sig },
          body: rawWebhook
        });
        if (!payRes.ok) {
          metrics.failedOrders += 1;
          metrics.recordError("payment_webhook", `HTTP ${payRes.status}`);
          return;
        }

        // 3. Restaurant accepts
        const acceptRes = await timedFetch(metrics, `${baseUrl}/api/orders/${orderId}/status`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${restaurant.token}`
          },
          body: JSON.stringify({ status: "ACCEPTED" })
        });
        if (!acceptRes.ok) {
          metrics.failedOrders += 1;
          metrics.recordError("restaurant_accept", `HTTP ${acceptRes.status}`);
          return;
        }

        // 4. Restaurant marks READY -> triggers async BullMQ dispatch
        const readyAt = Date.now();
        const readyRes = await timedFetch(metrics, `${baseUrl}/api/orders/${orderId}/status`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${restaurant.token}`
          },
          body: JSON.stringify({ status: "READY" })
        });
        if (!readyRes.ok) {
          metrics.failedOrders += 1;
          metrics.recordError("restaurant_ready", `HTTP ${readyRes.status}`);
          return;
        }

        // 5-6. Poll riders for the offer and accept via real API
        let acceptedRiderId: string | null = null;
        while (Date.now() - readyAt < dispatchWaitTimeoutMs && !acceptedRiderId) {
          for (const rider of actors.riders) {
            const offersRes = await timedFetch(metrics, `${baseUrl}/api/riders/${rider.id}/offers`, {
              headers: { Authorization: `Bearer ${rider.token}` }
            });
            if (!offersRes.ok) {
              continue;
            }
            const offersJson = (await offersRes.json()) as {
              offers: Array<{ offer_id: string; order_id: string }>;
            };
            const match = offersJson.offers.find((o) => o.order_id === orderId);
            if (!match) {
              continue;
            }

            const acceptOfferRes = await timedFetch(
              metrics,
              `${baseUrl}/api/riders/${rider.id}/offers/${match.offer_id}/accept`,
              {
                method: "POST",
                headers: { Authorization: `Bearer ${rider.token}` }
              }
            );
            if (acceptOfferRes.ok) {
              acceptedRiderId = rider.id;
              metrics.offersAccepted += 1;
              metrics.recordDispatchLatency(Date.now() - readyAt);
              break;
            }
          }

          if (!acceptedRiderId) {
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          }
        }

        if (!acceptedRiderId) {
          metrics.failedOrders += 1;
          metrics.offerTimeoutCount += 1;
          metrics.recordError("dispatch_wait", `Order ${orderId} was not assigned within timeout`);
          return;
        }

        const assignedRider = riderById.get(acceptedRiderId)!;
        const currentPos = riderPositions.get(acceptedRiderId) ?? DEFAULT_ORIGIN;
        const movedTowardPickup = moveTowards(currentPos, DEFAULT_ORIGIN, stepKmPerPing);
        riderPositions.set(acceptedRiderId, movedTowardPickup);
        await timedFetch(metrics, `${baseUrl}/api/riders/${acceptedRiderId}/location`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${assignedRider.token}`
          },
          body: JSON.stringify({ lat: movedTowardPickup.lat, lng: movedTowardPickup.lng })
        });
        metrics.totalLocationUpdates += 1;

        // 8. Rider picks up order
        const pickedRes = await timedFetch(metrics, `${baseUrl}/api/orders/${orderId}/status`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${assignedRider.token}`
          },
          body: JSON.stringify({ status: "PICKED_UP" })
        });
        if (!pickedRes.ok) {
          metrics.failedOrders += 1;
          metrics.recordError("rider_pickup", `HTTP ${pickedRes.status}`);
          return;
        }

        // Move toward delivery location
        const movedTowardDrop = moveTowards(movedTowardPickup, deliveryLocation, stepKmPerPing);
        riderPositions.set(acceptedRiderId, movedTowardDrop);
        await timedFetch(metrics, `${baseUrl}/api/riders/${acceptedRiderId}/location`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${assignedRider.token}`
          },
          body: JSON.stringify({ lat: movedTowardDrop.lat, lng: movedTowardDrop.lng })
        });
        metrics.totalLocationUpdates += 1;

        // 10. Rider delivers order (releases capacity)
        const deliveredRes = await timedFetch(metrics, `${baseUrl}/api/orders/${orderId}/status`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${assignedRider.token}`
          },
          body: JSON.stringify({ status: "DELIVERED" })
        });
        if (!deliveredRes.ok) {
          metrics.failedOrders += 1;
          metrics.recordError("rider_deliver", `HTTP ${deliveredRes.status}`);
          return;
        }

        metrics.totalOrdersDelivered += 1;
      } catch (error) {
        metrics.failedOrders += 1;
        metrics.recordError("order_flow", error instanceof Error ? error.message : "Unknown error");
      }
    });
  } finally {
    stopPinging = true;
    clearInterval(pingTimer);
  }

  // Verify authoritative PostgreSQL concurrency invariants
  const dupAssignments = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*)::bigint AS cnt
    FROM (
      SELECT "orderId"
      FROM dispatch_offers
      WHERE status = 'ACCEPTED'
      GROUP BY "orderId"
      HAVING COUNT(*) > 1
    ) t
  `;
  const capViolations = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*)::bigint AS cnt
    FROM riders
    WHERE "activeLoad" > capacity OR "activeLoad" < 0
  `;

  metrics.duplicateAssignmentCount = Number(dupAssignments[0]?.cnt ?? 0);
  metrics.capacityViolationCount = Number(capViolations[0]?.cnt ?? 0);

  const endedAt = new Date().toISOString();
  const snapshot = metrics.snapshot(Date.parse(endedAt));
  const invariantsPassed =
    snapshot.duplicateAssignmentCount === 0 && snapshot.capacityViolationCount === 0;

  const report: SimulationReport = {
    startedAt,
    endedAt,
    config: {
      orders: options.orders,
      riders: options.riders,
      restaurants: options.restaurants,
      customers: options.customers,
      riderCapacity: options.riderCapacity,
      locationIntervalMs: options.locationIntervalMs,
      concurrency: options.concurrency,
      baseUrl
    },
    metrics: snapshot,
    invariantsPassed
  };

  writeSimulationReports(report);
  return report;
}
