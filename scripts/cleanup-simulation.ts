import "dotenv/config";
import { prisma } from "../src/config/database";
import { redis } from "../src/config/redis";
import {
  RIDER_GEO_KEY,
  riderLastPingKey,
  riderMetaKey
} from "../src/modules/riders/rider-availability.service";

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run simulation cleanup in production.");
  }

  const runId = readArg("--run-id");
  const confirmed = process.argv.includes("--confirm");

  if (!runId || !/^eval-[a-z0-9-]+$/i.test(runId)) {
    throw new Error("Provide a valid simulation run ID via --run-id eval-<id>.");
  }

  if (!confirmed) {
    throw new Error("Destructive cleanup requires explicit --confirm flag.");
  }

  const emailPrefix = `${runId}+`;
  const users = await prisma.user.findMany({
    where: { email: { startsWith: emailPrefix, endsWith: "@tomatolive.eval" } },
    select: { id: true }
  });

  if (users.length === 0) {
    console.log(`No simulation records found for run ID: ${runId}`);
    return;
  }

  const userIds = users.map((u) => u.id);
  const restaurants = await prisma.restaurant.findMany({
    where: { userId: { in: userIds } },
    select: { id: true }
  });
  const restaurantIds = restaurants.map((r) => r.id);

  const riders = await prisma.rider.findMany({
    where: { userId: { in: userIds } },
    select: { id: true }
  });
  const riderIds = riders.map((r) => r.id);

  const orders = await prisma.order.findMany({
    where: {
      OR: [
        { customerId: { in: userIds } },
        ...(restaurantIds.length > 0 ? [{ restaurantId: { in: restaurantIds } }] : []),
        ...(riderIds.length > 0 ? [{ riderId: { in: riderIds } }] : [])
      ]
    },
    select: { id: true }
  });
  const orderIds = orders.map((o) => o.id);

  await prisma.$transaction(async (tx) => {
    if (orderIds.length > 0) {
      await tx.outboxEvent.deleteMany({ where: { aggregateId: { in: orderIds } } });
      await tx.payment.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.dispatchOffer.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
      await tx.order.deleteMany({ where: { id: { in: orderIds } } });
    }
    if (riderIds.length > 0) {
      await tx.riderLocationHistory.deleteMany({ where: { riderId: { in: riderIds } } });
      await tx.rider.deleteMany({ where: { id: { in: riderIds } } });
    }
    if (restaurantIds.length > 0) {
      await tx.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
    }
    await tx.user.deleteMany({ where: { id: { in: userIds } } });
  });

  // Best-effort Redis cleanup for simulation rider keys
  try {
    if (riderIds.length > 0) {
      if (redis.status === "wait") {
        await redis.connect();
      }
      if (redis.status === "ready") {
        const pipe = redis.pipeline();
        pipe.zrem(RIDER_GEO_KEY, ...riderIds);
        for (const riderId of riderIds) {
          pipe.del(riderMetaKey(riderId), riderLastPingKey(riderId));
        }
        await pipe.exec();
      }
    }
  } catch {
    // Redis cleanup skipped if Redis is not currently running.
  }

  console.log(
    `Cleaned up run ${runId}: ${userIds.length} users, ${restaurantIds.length} restaurants, ${riderIds.length} riders, ${orderIds.length} orders.`
  );
}

main()
  .catch((error: unknown) => {
    console.error("Cleanup failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([prisma.$disconnect(), redis.quit().catch(() => redis.disconnect())]);
  });
