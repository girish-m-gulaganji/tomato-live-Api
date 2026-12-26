# Tomato Live — API Documentation

Interactive Swagger UI is served at:
- **`http://localhost:5000/docs`** (alias: `/api/docs`)
- Raw OpenAPI 3.0.3 JSON: **`http://localhost:5000/docs.json`** (alias: `/api/docs.json`)

## Response Envelopes

Standard success envelope:
```json
{
  "success": true,
  "message": "Request successful",
  "data": {}
}
```

Standard error envelope:
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request",
    "details": []
  }
}
```

*(Note: `GET /api/riders/:id/offers`, `POST /api/support/ask`, and `POST /api/eval/actors` intentionally return the exact top-level shapes required by the challenge spec.)*

---

## Endpoints Summary

| Group | Method & Path | Auth / Role | Notes |
| --- | --- | --- | --- |
| Health | `GET /api/health` | Public | Liveness (`200 OK`) |
| Health | `GET /api/health/ready` | Public | Real PostgreSQL + Redis check (`200` / `503`) |
| Auth | `POST /api/auth/register` | Public | `CUSTOMER`, `RESTAURANT`, `RIDER` (`ADMIN` rejected) |
| Auth | `POST /api/auth/login` | Public | Returns `HS256` JWT `accessToken` |
| Auth | `GET /api/auth/me` | Bearer JWT | Current user profile (never `passwordHash`) |
| Orders | `POST /api/orders` | `CUSTOMER` | Requires `Idempotency-Key` header; server-computed `Decimal` total |
| Orders | `GET /api/orders/:id` | Role-scoped | `404` when missing or unauthorized |
| Orders | `POST /api/orders/:id/status` | Role-scoped | `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` |
| Tracking | `GET /api/orders/:id/track` | Role-scoped | SSE stream (Bearer header only, never query param) |
| Riders | `POST /api/riders/:id/location` | `RIDER` (own) / `ADMIN` | Redis GEO update + throttled PG sync |
| Dispatch | `GET /api/riders/:id/offers` | `RIDER` (own) | Pending unexpired offers |
| Dispatch | `POST /api/riders/:id/offers/:offerId/accept` | `RIDER` (own) | Atomic assignment; idempotent |
| Dispatch | `POST /api/riders/:id/offers/:offerId/reject` | `RIDER` (own) | Marks `REJECTED` & triggers re-dispatch |
| Payments | `POST /api/payments/webhook` | `X-Signature` HMAC | Raw-body verification; major currency units |
| Support | `POST /api/support/ask` | `CUSTOMER` (own) | AI tool calling + deterministic fallback (`20 req/min`) |
| Eval | `POST /api/eval/actors` | `EVAL_ENABLED=true` | Returns `404` when disabled |

---

## Key Integration Details

### Idempotency (`POST /api/orders`)
- Pass `Idempotency-Key: <unique-key>`.
- Same customer + same key + same payload → `200 OK` returning original order.
- Same customer + same key + different payload → `409 CONFLICT`.

### Payment Webhook Signing (`POST /api/payments/webhook`)
- Header: `X-Signature: t=<unix_seconds>,v1=<hex>`
- Algorithm: `HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, t + "." + rawBody)`
- Amount units: **major currency units** (`Decimal(12, 2)`, matching `Order.total`).
- Generate a test command via:
  ```bash
  npm run webhook:sign -- <order-uuid> 320
  ```

### SSE Tracking (`GET /api/orders/:id/track`)
```bash
curl -N -H "Authorization: Bearer <TOKEN>" http://localhost:5000/api/orders/<ORDER_ID>/track
```
- Events: `tracking.snapshot`, `rider.assigned`, `rider.location`, `order.status`, `tracking.completed`.
- Heartbeat `: heartbeat` every `15s`.
- Browser clients must use fetch-based SSE with the `Authorization` header (never query params).
- ETA is straight-line Haversine distance / `AVERAGE_RIDER_SPEED_KMH` (`etaIsEstimate: true`); returns `null` when coordinates are missing or rider location is stale (`> 60s`).
