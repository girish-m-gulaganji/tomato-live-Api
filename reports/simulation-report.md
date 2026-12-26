# Tomato Live — Simulation Report

- **Started:** 2026-12-25T15:53:24.794Z
- **Ended:** 2026-12-25T15:55:00.339Z
- **Duration:** 95544 ms
- **Concurrency Invariants:** PASS

## Configuration

| Setting | Value |
| --- | --- |
| Orders | 200 |
| Riders | 100 |
| Restaurants | 10 |
| Customers | 200 |
| Rider Capacity | 2 |
| Location Interval | 5000 ms |
| Concurrency | 25 |
| Base URL | http://localhost:5000 |

## Performance Metrics

| Metric | Value |
| --- | --- |
| Total orders created | 200 |
| Total orders delivered | 195 |
| Failed orders | 5 |
| Avg dispatch latency (ms) | 8926.29 |
| P95 dispatch latency (ms) | 21599 |
| Avg API response time (ms) | 150.19 |
| Total rider location updates | 2290 |
| Offers accepted | 195 |
| Offers rejected | 0 |
| Offer timeouts | 5 |
| Offer acceptance rate | 0.975 |
| Duplicate assignments | 0 |
| Capacity violations | 0 |

## Error Summary

- **[dispatch_wait]** Order 152cbbee-b4dc-4dfe-91ef-66966dd64182 was not assigned within timeout
- **[dispatch_wait]** Order 85b852fb-0782-4330-a09c-c5c44a5db200 was not assigned within timeout
- **[dispatch_wait]** Order 8936a073-47a0-4803-8218-68401d029559 was not assigned within timeout
- **[dispatch_wait]** Order 7437bfbb-c6db-4675-88a4-9de1819ee9e1 was not assigned within timeout
- **[dispatch_wait]** Order 57393824-4ec4-4451-9fd4-b96fdb5b2ac6 was not assigned within timeout
