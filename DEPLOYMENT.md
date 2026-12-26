# Tomato Live — Deployment Guide

## 1. Architecture Overview

Four runtime components:
1. **API Server** (`node dist/server.js`) — Express REST + SSE + Swagger UI (`/docs`).
2. **Background Worker** (`node dist/workers/dispatch.worker.js`) — BullMQ `dispatch-orders` worker, `offer-timeouts` delayed-job worker, and transactional outbox relay poller.
3. **PostgreSQL 16+** — Authoritative source of truth for users, restaurants, riders, orders, offers, payments, webhook events, and outbox events.
4. **Redis 7+** — High-frequency rider GEO index (`riders:locations`), availability metadata hashes, BullMQ queues, and Pub/Sub tracking fan-out.

## 2. Production Environment Variables

Never commit `.env` or real secrets. Configure these securely in your hosting platform:

| Variable | Required in prod | Description |
| --- | --- | --- |
| `PORT` | Optional (`5000`) | HTTP listen port |
| `NODE_ENV` | **Yes** (`production`) | Enables strict env validation & combined logs |
| `DATABASE_URL` | **Yes** | PostgreSQL URI |
| `REDIS_URL` | **Yes** | Redis URI |
| `JWT_SECRET` | **Yes** | Random secret, ≥16 chars, non-placeholder |
| `JWT_EXPIRES_IN` | Optional (`1h`) | JWT lifetime |
| `PAYMENT_WEBHOOK_SECRET` | **Yes** | HMAC webhook secret |
| `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` | Optional (`300`) | Replay window in seconds |
| `DISPATCH_RADIUS_KM` | Optional (`5`) | Nearby rider search radius |
| `OFFER_TIMEOUT_SECONDS` | Optional (`30`) | Offer expiry duration |
| `AVERAGE_RIDER_SPEED_KMH` | Optional (`25`) | Assumed speed for ETA estimate |
| `AI_PROVIDER` | Optional (`none`) | `none`, `openai`, or `gemini` |
| `AI_API_KEY` | If AI enabled | Provider API key |
| `AI_MODEL` | Optional | Override default model |
| `AI_TIMEOUT_MS` | Optional (`8000`) | AI request timeout |
| `EVAL_ENABLED` | **Keep `false`** | Enable only in isolated evaluation runs |

## 3. Docker Compose Deployment

```bash
cp .env.example .env
# Edit .env with strong production secrets and EVAL_ENABLED=false
docker compose up --build -d
```

Services started: `postgres`, `redis`, `api` (runs `prisma migrate deploy` on boot), and `worker`.

Verify readiness:
```bash
curl http://localhost:5000/api/health/ready
```

## 4. Non-Docker Deployment Steps

```bash
npm ci
npx prisma generate
npx prisma migrate deploy
npm run build

# Start API and worker as separate supervised processes (PM2 / systemd / containers)
node dist/server.js
node dist/workers/dispatch.worker.js
```

## 5. Graceful Shutdown

Both API and worker handle `SIGINT` and `SIGTERM`:
- **API:** stops accepting new connections, closes active SSE streams, disconnects Redis Pub/Sub, Redis, and PostgreSQL (10s forced-exit timeout).
- **Worker:** stops outbox polling, closes both BullMQ workers gracefully, closes queues and Redis/PostgreSQL connections.

## 6. Operational Security Checklist

- `EVAL_ENABLED=false` in production.
- Strong unique `JWT_SECRET` (≥32 random bytes recommended).
- Restrict `CORS` origin in production reverse proxy / app config as needed.
- Never run `npm run db:seed` or `npm run cleanup:sim` in production (both scripts enforce `NODE_ENV !== "production"`).
- Enable TLS termination in front of both REST and SSE endpoints; disable proxy buffering (`X-Accel-Buffering: no` is already sent by the SSE handler).
