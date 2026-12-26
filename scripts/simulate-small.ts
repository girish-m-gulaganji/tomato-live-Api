import "dotenv/config";
import { disconnectDatabase } from "../src/config/database";
import { disconnectRedis } from "../src/config/redis";
import { runDeliverySimulation } from "../src/simulator/simulator.service";

async function main(): Promise<void> {
  const report = await runDeliverySimulation({
    orders: 10,
    riders: 5,
    restaurants: 2,
    customers: 10,
    riderCapacity: 2,
    locationIntervalMs: Number(process.env.SIM_LOCATION_INTERVAL_MS || 5000),
    concurrency: 5,
    baseUrl: process.env.SIM_BASE_URL || `http://localhost:${process.env.PORT || 5000}`
  });

  console.log("Small simulation finished.");
  console.log(JSON.stringify(report.metrics, null, 2));
  console.log(`Reports saved to reports/simulation-report.json and reports/simulation-report.md`);
  if (!report.invariantsPassed) {
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    console.error("Small simulation failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
  });
