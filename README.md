# Tomato Live — Food Delivery Backend

Production-oriented food delivery backend built with **Node.js**, **Express**, **TypeScript**, **PostgreSQL (Prisma)**, **Redis (GEO + Pub/Sub)**, and **BullMQ**.

> **Status:** All **10 implementation phases + Phase 11 final audit** complete. **`73/73` automated tests passing** across 13 suites against live PostgreSQL and live Redis.

---

## Architecture

```text
Client / Browser / Simulator
        │
        ▼
  Express API (src/server.ts)          ──► Swagger UI (/docs & /api/docs)
   ├─ Auth (JWT HS256 + RBAC)
   ├─ Orders (Transactional + Idempotency + Outbox)
   ├─ Payments (Raw-body HMAC-SHA256 Webhook)
   ├─ Riders (Location ingestion → Redis GEO)
   ├─ Dispatch Offers (Row-locked accept / reject)
   ├─ Tracking (SSE + Redis Pub/Sub + Haversine ETA)
   ├─ Support (Read-only AI tool calling + deterministic fallback)
   └─ Eval (POST /api/eval/actors, gated by EVAL_ENABLED=true)
        │                          │
        ▼                          ▼
  PostgreSQL (Prisma)            Redis
  (Authoritative state,          (GEO riders:locations,
   partial unique indexes,        Pub/Sub tracking,
   CHECK constraints, outbox)     BullMQ queues)
                                   │
                                   ▼
                        Background Worker (src/workers/dispatch.worker.ts)
                         ├─ dispatch-orders worker
                         ├─ offer-timeouts delayed worker
                         └─ transactional outbox relay poller
```

## Technology Stack

- **Runtime:** Node.js 20+ (verified on Node `v22.16.0`)
- **Framework:** Express 4, Helmet, CORS, Morgan
- **Language:** TypeScript 5 (`strict: true`, ES2022, CommonJS)
- **Database:** PostgreSQL 16+ with Prisma ORM 6 (`5` versioned migrations)
- **Cache / Queue / Realtime:** Redis 7+ with `ioredis` & `bullmq`
- **Validation & Security:** Zod, `bcryptjs`, `jsonwebtoken`, Node.js `crypto` HMAC-SHA256
- **Docs:** OpenAPI 3.0.3 + Swagger UI (`/docs` and `/api/docs`)
- **Testing:** Vitest + Supertest (`13` suites, `73` tests)

## Prerequisites

- Node.js **20+** and npm **10+**
- PostgreSQL **16+** (local or Docker Compose)
- Redis **7+** (local or Docker Compose)

## Installation & Setup

```bash
cd tomato-live
npm install
```

Copy `.env.example` to `.env` (**never commit `.env`**):

- **Windows (PowerShell):** `Copy-Item .env.example .env`
- **macOS / Linux:** `cp .env.example .env`

Start infrastructure via Docker Compose (if not using local services):

```bash
docker compose up -d postgres redis
```

Apply migrations, generate Prisma Client, and seed development users:

```bash
npx prisma migrate deploy
npx prisma generate
npm run db:seed
```

Seeded dev password for all accounts: `TomatoLiveDev!123` (`admin@tomatolive.dev`, `alice@tomatolive.dev`, `bob@tomatolive.dev`, `spicegarden@tomatolive.dev`, `urbanbites@tomatolive.dev`, `rider1@tomatolive.dev`–`rider3@tomatolive.dev`).

## Running API & Worker

Run in **two terminals**:

```powershell
# Terminal 1: API server
npm run dev                  # http://localhost:5000 (or $env:EVAL_ENABLED="true"; npm run dev)

# Terminal 2: BullMQ dispatch & offer-timeout worker + outbox relay
npm run worker:dev
```

Production build:

```bash
npm run build
npm start            # API
npm run worker:start # Worker
```

## Swagger / Documentation

- **Swagger UI:** `http://localhost:5000/docs` (also `/api/docs`)
- **OpenAPI JSON:** `http://localhost:5000/docs.json` (also `/api/docs.json`)
- See also [API_DOCUMENTATION.md](./API_DOCUMENTATION.md), [DEPLOYMENT.md](./DEPLOYMENT.md), [FINAL_AUDIT.md](./FINAL_AUDIT.md), and [TEST_REPORT.md](./TEST_REPORT.md).

## Testing

```bash
npm run typecheck    # TypeScript strict check
npm test             # All 13 suites (73 tests, requires live PostgreSQL + Redis)
npm run build        # Production compile to dist/
```

## Simulation & Utilities

Requires running API (`EVAL_ENABLED=true`), worker, PostgreSQL, and Redis:

```bash
npm run simulate:small   # 10 orders, 5 riders, 2 restaurants, 10 customers
npm run simulate         # 200 orders, 100 riders, 10 restaurants, 200 customers
```

Reports are written to `reports/simulation-report.json` and `reports/simulation-report.md` (zero JWTs/secrets).

Other utilities:
```bash
npm run db:studio                                # Visual DB browser
npm run webhook:sign -- <order-uuid> 320         # Generate signed webhook curl
npm run cleanup:sim -- --run-id eval-<id> --confirm
```
