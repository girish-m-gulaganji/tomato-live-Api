export interface SimulationErrorEntry {
  stage: string;
  message: string;
}

export interface SimulationMetricsSnapshot {
  totalOrdersCreated: number;
  totalOrdersDelivered: number;
  failedOrders: number;
  avgDispatchLatencyMs: number | null;
  p95DispatchLatencyMs: number | null;
  avgApiResponseTimeMs: number | null;
  totalLocationUpdates: number;
  offersAccepted: number;
  offersRejected: number;
  offerTimeoutCount: number;
  offerAcceptanceRate: number | null;
  duplicateAssignmentCount: number;
  capacityViolationCount: number;
  totalDurationMs: number;
  errors: SimulationErrorEntry[];
}

const MAX_RECORDED_ERRORS = 50;

function average(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Number((sum / values.length).toFixed(2));
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[index].toFixed(2));
}

export class SimulationMetrics {
  totalOrdersCreated = 0;
  totalOrdersDelivered = 0;
  failedOrders = 0;
  totalLocationUpdates = 0;
  offersAccepted = 0;
  offersRejected = 0;
  offerTimeoutCount = 0;
  duplicateAssignmentCount = 0;
  capacityViolationCount = 0;

  private readonly dispatchLatenciesMs: number[] = [];
  private readonly apiLatenciesMs: number[] = [];
  private readonly errors: SimulationErrorEntry[] = [];
  private readonly startedAtMs = Date.now();

  recordApiLatency(ms: number): void {
    this.apiLatenciesMs.push(ms);
  }

  recordDispatchLatency(ms: number): void {
    this.dispatchLatenciesMs.push(ms);
  }

  recordError(stage: string, message: string): void {
    if (this.errors.length >= MAX_RECORDED_ERRORS) {
      return;
    }
    // Redact any accidental bearer tokens before storing error details.
    const sanitized = message.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]");
    this.errors.push({ stage, message: sanitized.slice(0, 300) });
  }

  snapshot(endedAtMs: number = Date.now()): SimulationMetricsSnapshot {
    const totalOffers = this.offersAccepted + this.offersRejected + this.offerTimeoutCount;
    return {
      totalOrdersCreated: this.totalOrdersCreated,
      totalOrdersDelivered: this.totalOrdersDelivered,
      failedOrders: this.failedOrders,
      avgDispatchLatencyMs: average(this.dispatchLatenciesMs),
      p95DispatchLatencyMs: percentile(this.dispatchLatenciesMs, 95),
      avgApiResponseTimeMs: average(this.apiLatenciesMs),
      totalLocationUpdates: this.totalLocationUpdates,
      offersAccepted: this.offersAccepted,
      offersRejected: this.offersRejected,
      offerTimeoutCount: this.offerTimeoutCount,
      offerAcceptanceRate:
        totalOffers > 0 ? Number((this.offersAccepted / totalOffers).toFixed(4)) : null,
      duplicateAssignmentCount: this.duplicateAssignmentCount,
      capacityViolationCount: this.capacityViolationCount,
      totalDurationMs: Math.max(0, endedAtMs - this.startedAtMs),
      errors: [...this.errors]
    };
  }
}
