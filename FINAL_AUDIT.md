# Tomato Live — Final Engineering Audit

**Audit Date:** `2026-12-25`  
**Scope:** Phases 1–10 backend, database, Redis, BullMQ workers, SSE tracking, HMAC payment webhook, AI customer support, evaluation hooks, simulator, Docker/deployment readiness, and documentation.

---

## 1. Mandatory Requirements Checklist

| Category | Requirement | Status | Verification Evidence |
| --- | --- | --- | --- |
| **Authentication** | JWT authentication (`HS256`, expiry, claim validation) | **PASS** | `src/utils/jwt.ts`, `src/middleware/auth.middleware.ts`, `tests/auth.test.ts` (`11/11`) |
| | `CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN` RBAC | **PASS** | `authorizeRoles`, `tests/auth.test.ts` |
| | `bcryptjs` password hashing, no `passwordHash` leakage | **PASS** | `src/utils/password.ts`, explicit Prisma `select` projections |
| | Cross-user resource isolation | **PASS** | Verified in `orders.test.ts`, `dispatch.test.ts`, `tracking.test.ts`, `support.test.ts` |
| **Order Management** | `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/status` | **PASS** | `tests/integration/orders.test.ts` (`9/9`, live PostgreSQL) |
| | `Idempotency-Key` prevents duplicates & detects payload mismatch (`409`) | **PASS** | `UNIQUE(customerId, idempotencyKey)` + SHA-256 request hash + `P2002` recovery |
| | Invalid/backward status transitions rejected (`409`) | **PASS** | `src/modules/orders/orders.state-machine.ts` |
| | `OrderStatusHistory` recorded atomically | **PASS** | Same PostgreSQL transaction as status update |
| **Rider Location** | `POST /api/riders/:id/location` (`RIDER` own / `ADMIN`) | **PASS** | `tests/rider-location.test.ts` (`8/8`) |
| | Redis GEO (`riders:locations`) stores & retrieves nearby riders | **PASS** | `tests/integration/redis-geo.test.ts` (`1/1`, live Redis) |
| | 60-second online/offline window | **PASS** | `RIDER_ONLINE_WINDOW_MS = 60_000` in `rider-availability.service.ts` |
| | Offline, inactive, and full-capacity riders excluded | **PASS** | Verified in unit tests and `dispatch.test.ts` |
| | Throttled PostgreSQL sync (avoids 5s write amplification) | **PASS** | `RIDER_DB_SYNC_INTERVAL_MS = 15_000` |
| **Dispatch** | `READY` triggers async dispatch via transactional outbox + BullMQ | **PASS** | `outbox_events` + `dispatch.worker.ts` + `dispatch-bullmq.test.ts` (`1/1`) |
| | Nearest eligible rider receives offer | **PASS** | `dispatch.service.ts` + `findNearbyRiders` |
| | Offers expire after 30s (`OFFER_TIMEOUT_SECONDS`) & re-dispatch | **PASS** | BullMQ delayed `offer-timeouts` job + PostgreSQL `expiresAt` check |
| | One pending & one accepted offer per order | **PASS** | Partial unique indexes `dispatch_offers_one_pending_per_order_idx` & `dispatch_offers_one_accepted_per_order_idx` |
| | Rider capacity never exceeded; atomic accept; idempotent repeat accept | **PASS** | `Order → Rider → Offer` `FOR UPDATE` locking + DB `CHECK` constraint (`activeLoad <= capacity`) |
| | Concurrent accept vs timeout & duplicate worker races | **PASS** | Verified by newly added test in `tests/integration/dispatch.test.ts` (`6/6`) |
| **Live Tracking** | `GET /api/orders/:id/track` SSE (`text/event-stream`, `no-cache`, `keep-alive`) | **PASS** | `tests/tracking.test.ts` (`8/8`) |
| | Redis Pub/Sub (`order:{orderId}:tracking`) across connections | **PASS** | `tests/integration/redis-pubsub.test.ts` (`1/1`, live Redis) |
| | Events: `tracking.snapshot`, `rider.assigned`, `rider.location`, `order.status`, `tracking.completed` | **PASS** | Verified in `tracking.service.ts` & `tracking.test.ts` |
| | Haversine ETA, restaurant before pickup, delivery after pickup, `null` when stale/missing | **PASS** | `eta.service.ts` + `tracking.test.ts` |
| | 15s heartbeat, disconnect cleanup, backpressure guard, graceful shutdown | **PASS** | `tracking.service.ts` + `server.ts` |
| **Payment Webhook** | `POST /api/payments/webhook` raw-body `HMAC-SHA256` verification | **PASS** | `express.raw()` mounted before `express.json()` + `timingSafeEqual` |
| | Replay timestamp tolerance (`300s`), amount check (`Prisma.Decimal`) | **PASS** | `tests/integration/payments.test.ts` (`5/5`, live PostgreSQL) |
| | Duplicate/concurrent webhook idempotency & conflict (`409`) | **PASS** | `webhook_events.eventId` unique + `payloadHash` fingerprint |
| | Unpaid orders cannot be accepted; payment never auto-accepts | **PASS** | `orders.state-machine.ts` + `payments.test.ts` |
| **AI Support** | `POST /api/support/ask` (`CUSTOMER` own orders) | **PASS** | `tests/integration/support.test.ts` (`5/5`, live PostgreSQL) |
| | Read-only closure-bound tools (no model override, no SQL) | **PASS** | `support.tools.ts` |
| | Grounded `status`, `eta_minutes`, `delay_reason` + deterministic fallback | **PASS** | `support.service.ts`, `delay.service.ts`, `ai.provider.ts` |
| | Rate limiting (20 req/min/customer) & input bounds | **PASS** | `support.routes.ts`, `support.validation.ts` |
| **Evaluation Hook** | `POST /api/eval/actors` disabled (`404`) by default | **PASS** | `eval.routes.ts`, `eval.test.ts` (`4/4`) |
| | Returns riders/restaurants/customers with valid JWTs when `EVAL_ENABLED=true` | **PASS** | Verified live & in `eval.test.ts` |

---

## 2. Required API Contract Verification

All 10 mandatory endpoints plus health, auth, reject, and docs routes are verified:
- `POST /api/orders`
- `GET /api/orders/:id`
- `POST /api/orders/:id/status`
- `POST /api/riders/:id/location`
- `GET /api/riders/:id/offers`
- `POST /api/riders/:id/offers/:offerId/accept`
- `POST /api/riders/:id/offers/:offerId/reject`
- `GET /api/orders/:id/track`
- `POST /api/payments/webhook`
- `POST /api/support/ask`
- `POST /api/eval/actors`

Swagger/OpenAPI UI verified returning HTTP `200` at **both** `/docs` and `/api/docs` (spec JSON at `/docs.json` and `/api/docs.json`, `16` documented paths).

---

## 3. Issues Found & Fixed During Phase 11 Audit

1. **Missing `/docs` route alias** — Mounted Swagger UI at both `/docs` and `/api/docs` (and JSON at `/docs.json` and `/api/docs.json`) in `src/app.ts` to match the `/docs` audit requirement.
2. **Missing `.dockerignore`** — Created `.dockerignore` excluding `node_modules`, `dist`, `.env`, `.git`, `reports`, `coverage`, and `tests`.
3. **Redis GEO candidate starvation & ghost member buildup** — Discovered during live test run after the 200-order simulation (`tests/integration/redis-geo.test.ts` failed when 40 closer simulation/eval riders filled `COUNT limit * 4`). Fixed in `src/modules/riders/rider-location.service.ts` by increasing `candidateLimit` to `Math.min(Math.max(limit * 20, 200), 1000)` and lazily pruning expired ghost GEO members whose metadata TTL lapsed (`ZREM`). Also isolated `redis-geo.test.ts` to New Delhi coordinates so it never collides with Bengaluru simulation runs.
4. **Added missing concurrency race test** — Added explicit test for **two concurrent dispatch workers processing the same order** and **accept vs offer-timeout expiry race** in `tests/integration/dispatch.test.ts` (now `6/6`).

---

## 4. Remaining Risks / Notes

- **5/200 simulation orders timed out waiting for rider** in the pre-fix 200-order run (`195/200` delivered, `0` duplicate assignments, `0` capacity violations). Re-running `npm run simulate` after our `candidateLimit` fix is recommended; increasing `SIM_RIDER_CAPACITY` or `dispatchWaitTimeoutMs` reduces burst wait timeouts.
- **50,000 orders/day capacity:** Not claimed as benchmarked. The 200-order burst ran at `~2.1 orders/sec` locally (`195` delivered in `95.5s`); 50,000/day averages `~0.58 orders/sec` (with higher peak bursts), which should be validated via a dedicated staging load test with pooled Postgres, clustered Redis, and horizontal API/worker replicas.
- **Evaluation security:** Keep `EVAL_ENABLED=false` in production deployments.
- **Live AI key:** `AI_PROVIDER` defaults to `"none"` (deterministic evidence-based fallback). Set `AI_PROVIDER`, `AI_API_KEY`, and `AI_MODEL` in production to enable live OpenAI/Gemini replies.
