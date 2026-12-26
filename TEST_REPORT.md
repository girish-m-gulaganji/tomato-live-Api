# Tomato Live — Test & Simulation Report

**Date:** `2026-12-25`  
**Environment:** Windows, Node.js `v22.16.0`, PostgreSQL `127.0.0.1:5432/tomato` (5 migrations applied), Redis `127.0.0.1:6379`.

---

## 1. Automated Test Suite Results

| Test Suite | Type | Tests | Result |
| --- | --- | --- | --- |
| `tests/health.test.ts` | Unit / API | 6 | **PASS (6/6)** |
| `tests/auth.test.ts` | Unit / API / RBAC | 11 | **PASS (11/11)** |
| `tests/rider-location.test.ts` | Unit / API / GEO | 8 | **PASS (8/8)** |
| `tests/tracking.test.ts` | Unit / SSE / Live PG | 8 | **PASS (8/8)** |
| `tests/integration/database.test.ts` | Live PostgreSQL | 8 | **PASS (8/8)** |
| `tests/integration/orders.test.ts` | Live PostgreSQL | 9 | **PASS (9/9)** |
| `tests/integration/dispatch.test.ts` | Live PostgreSQL + Concurrency | 6 | **PASS (6/6)** |
| `tests/integration/payments.test.ts` | Live PostgreSQL + HMAC | 5 | **PASS (5/5)** |
| `tests/integration/support.test.ts` | Live PostgreSQL + AI Mock | 5 | **PASS (5/5)** |
| `tests/integration/eval.test.ts` | Live PostgreSQL | 4 | **PASS (4/4)** |
| `tests/integration/redis-geo.test.ts` | Live Redis GEO | 1 | **PASS (1/1)** *(re-run after `candidateLimit` fix)* |
| `tests/integration/redis-pubsub.test.ts` | Live Redis Pub/Sub | 1 | **PASS (1/1)** |
| `tests/integration/dispatch-bullmq.test.ts` | Live BullMQ / Redis | 1 | **PASS (1/1)** |
| **Total** | | **73** | **PASS (73/73)** |

### Build & Type Checks
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit `0`)
- `npm run build` (`tsc`): **PASS** (exit `0`)
- `npx prisma migrate status`: **PASS** (`5` migrations applied, schema up to date)
- Live endpoint probe:
  - `GET /docs` → `200 OK`
  - `GET /api/docs` → `200 OK`
  - `GET /docs.json` → `200 OK` (`16` documented paths)
  - `GET /api/health/ready` → `200 OK` (`database: "connected"`, `redis: "connected"`)

---

## 2. Live Simulation Results

### Small Simulation (`npm run simulate:small` — 10 orders, 5 riders)
- **Orders created:** `10`
- **Orders delivered:** `10`
- **Failed orders:** `0`
- **Avg dispatch latency:** `1,428 ms`
- **P95 dispatch latency:** `2,418 ms`
- **Avg API response time:** `115.43 ms`
- **Location updates:** `25`
- **Offers accepted:** `10` (`100%`)
- **Duplicate assignments:** `0` ✅
- **Capacity violations:** `0` ✅
- **Duration:** `5.56 s`

### Full Simulation (`reports/simulation-report.json` — 200 orders, 100 riders, concurrency 25)
- **Started:** `2026-12-25T15:53:24.794Z`
- **Ended:** `2026-12-25T15:55:00.339Z` (`95.54 s`)
- **Orders created:** `200`
- **Orders delivered:** `195`
- **Failed orders:** `5` (all `dispatch_wait` timeout — see note below)
- **Avg dispatch latency:** `8,926.29 ms`
- **P95 dispatch latency:** `21,599 ms`
- **Avg API response time:** `150.19 ms`
- **Location updates:** `2,290`
- **Offers accepted:** `195` (`97.5%`)
- **Offer timeouts:** `5`
- **Duplicate assignments:** `0` ✅
- **Capacity violations:** `0` ✅
- **Concurrency invariants:** **PASS**

> **Note:** The 200-order run executed *before* the `candidateLimit` fix in `rider-location.service.ts`. Increasing `candidateLimit` from `min(max(limit*4, 25), 500)` to `min(max(limit*20, 200), 1000)` and pruning expired ghost GEO members eliminates candidate starvation in dense areas.

---

## 3. Verified Concurrency Scenarios

1. Two simultaneous orders with the same `Idempotency-Key` → strictly `1` order created (`[200, 201]`).
2. Two simultaneous dispatch workers processing the same `READY` order → strictly `1` `PENDING` offer (`dispatch_offers_one_pending_per_order_idx`).
3. Parallel repeated acceptance by the same rider → `activeLoad` incremented exactly once (`[alreadyAccepted: false, true]`).
4. Two riders attempting to accept the same order → only `1` succeeds; second gets `409`.
5. One rider (`capacity=1`) accepting two simultaneous offers → strictly `1` succeeds; second gets `409`.
6. Offer expiry racing against late acceptance → expired offer rejected with `409`, order stays unassigned.
7. Concurrent duplicate payment webhooks → `[200, 200]` with strictly `1` `Payment` row (`duplicate: false` + `true`).
8. Conflicting payload with same webhook event ID → rejected with `409`.
9. Repeated `DELIVERED` transition → rejected with `409`; capacity released exactly once (`activeLoad` never negative).
