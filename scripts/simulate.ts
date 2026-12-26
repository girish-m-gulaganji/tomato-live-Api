import "dotenv/config";
import { disconnectDatabase } from "../src/config/database";
import { disconnectRedis } from "../src/config/redis";
import { runDeliverySimulation } from "../src/simulator/simulator.service";

function readInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

async function main(): Promise<void> {
  const report = await runDeliverySimulation({
    orders: readInt("SIM_ORDERS", 200),
    riders: readInt("SIM_RIDERS", 100),
    restaurants: readInt("SIM_RESTAURANTS", 10),
    customers: readInt("SIM_CUSTOMERS", 200),
    riderCapacity: readInt("SIM_RIDER_CAPACITY", 2),
    locationIntervalMs: readInt("SIM_LOCATION_INTERVAL_MS", 5000),
    concurrency: readInt("SIM_CONCURRENCY", 25),
    baseUrl: process.env.SIM_BASE_URL || `http://localhost:${process.env.PORT || 5000}`
  });

  console.log("Simulation finished.");
  console.log(JSON.stringify(report.metrics, null, 2));
  console.log(`Reports saved to reports/simulation-report.json and reports/simulation-report.md`);
  if (!report.invariantsPassed) {
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    console.error("Simulation failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
  });
