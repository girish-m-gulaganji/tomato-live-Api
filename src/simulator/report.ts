import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SimulationMetricsSnapshot } from "./metrics";

export interface SimulationConfigSummary {
  orders: number;
  riders: number;
  restaurants: number;
  customers: number;
  riderCapacity: number;
  locationIntervalMs: number;
  concurrency: number;
  baseUrl: string;
}

export interface SimulationReport {
  startedAt: string;
  endedAt: string;
  config: SimulationConfigSummary;
  metrics: SimulationMetricsSnapshot;
  invariantsPassed: boolean;
}

export function renderSimulationMarkdown(report: SimulationReport): string {
  const { config, metrics } = report;
  return [
    "# Tomato Live — Simulation Report",
    "",
    `- **Started:** ${report.startedAt}`,
    `- **Ended:** ${report.endedAt}`,
    `- **Duration:** ${metrics.totalDurationMs} ms`,
    `- **Concurrency Invariants:** ${report.invariantsPassed ? "PASS" : "FAIL"}`,
    "",
    "## Configuration",
    "",
    "| Setting | Value |",
    "| --- | --- |",
    `| Orders | ${config.orders} |`,
    `| Riders | ${config.riders} |`,
    `| Restaurants | ${config.restaurants} |`,
    `| Customers | ${config.customers} |`,
    `| Rider Capacity | ${config.riderCapacity} |`,
    `| Location Interval | ${config.locationIntervalMs} ms |`,
    `| Concurrency | ${config.concurrency} |`,
    `| Base URL | ${config.baseUrl} |`,
    "",
    "## Performance Metrics",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| Total orders created | ${metrics.totalOrdersCreated} |`,
    `| Total orders delivered | ${metrics.totalOrdersDelivered} |`,
    `| Failed orders | ${metrics.failedOrders} |`,
    `| Avg dispatch latency (ms) | ${metrics.avgDispatchLatencyMs ?? "N/A"} |`,
    `| P95 dispatch latency (ms) | ${metrics.p95DispatchLatencyMs ?? "N/A"} |`,
    `| Avg API response time (ms) | ${metrics.avgApiResponseTimeMs ?? "N/A"} |`,
    `| Total rider location updates | ${metrics.totalLocationUpdates} |`,
    `| Offers accepted | ${metrics.offersAccepted} |`,
    `| Offers rejected | ${metrics.offersRejected} |`,
    `| Offer timeouts | ${metrics.offerTimeoutCount} |`,
    `| Offer acceptance rate | ${metrics.offerAcceptanceRate ?? "N/A"} |`,
    `| Duplicate assignments | ${metrics.duplicateAssignmentCount} |`,
    `| Capacity violations | ${metrics.capacityViolationCount} |`,
    "",
    "## Error Summary",
    "",
    metrics.errors.length === 0
      ? "No errors recorded."
      : metrics.errors.map((err) => `- **[${err.stage}]** ${err.message}`).join("\n"),
    ""
  ].join("\n");
}

export function writeSimulationReports(
  report: SimulationReport,
  outputDir: string = path.resolve(process.cwd(), "reports")
): { jsonPath: string; markdownPath: string } {
  mkdirSync(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, "simulation-report.json");
  const markdownPath = path.join(outputDir, "simulation-report.md");

  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(markdownPath, renderSimulationMarkdown(report), "utf8");

  return { jsonPath, markdownPath };
}
