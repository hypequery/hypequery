# Abuse and denial-of-service protections

What bounds a caller's ability to exhaust the app, layer by layer. No layer
has an unbounded queue. Each either admits, refuses with a closed error, or waits for a bounded time.

**Safety limits and commercial quotas are separate settings.** Everything here is a
safety limit, configured per instance, that protects the app and the
ClickHouse behind it. Plan quotas are enforced at the gateway on top of
these and never replace them.

## Layers

| # | Layer | Limit | Refusal | Where |
|---|---|---|---|---|
| 1 | Request body, gateway | 128 KiB dataset body, checked on `Content-Length` and again while streaming | 413 `budget-exceeded` | `lib/gateway/dataset-request-body.ts` |
| 2 | Request/response, MCP | 1 MiB request, 1 MiB response, 30 s deadline per exchange (120 s for an end user's `ask`) | JSON-RPC error; 504 on deadline | `lib/mcp-catalog/request-budget.ts` |
| 3 | Gateway rate and concurrency, shared by every gateway instance | Production: per caller 600 a minute (burst 60) and 8 concurrent; per project 1,200 a minute; per organisation 3,000 a minute and 64 concurrent. Each can be set with a `HYPEQUERY_GATEWAY_*` variable, and overridden per organisation. REST `execute` and MCP `query_dataset` share the buckets | 429 `HQ_CLOUD_GATEWAY_RATE_LIMITED` with `Retry-After`; MCP retryable tool error with `retryAfterSeconds` | `lib/limits/shared-limiter.ts`, `lib/config/shared-gateway-limits.ts` |
| 4 | Executor ingress | Bearer token checked before the body is read; 128 KiB body ceiling | 401; 413 | `apps/executor/src/service.ts` |
| 5 | Executor in-flight ceiling | Slots + queue per instance (32 + 64), checked before the body is read | 503 `HQ_EXEC_SATURATED`, `Retry-After: 1` | `apps/executor/src/service.ts` |
| 6 | Executor admission | Per instance 32, per organisation 16, per project 8. Bounded FIFO queue: 64 overall, each organisation limited to its own share, at most 2 s wait | 503 `HQ_EXEC_SATURATED`, `Retry-After: 1` | `apps/executor/src/admission.ts` |
| 7 | ClickHouse sockets | `max_open_connections` per pool = per-project slots | Waits inside an admitted slot only | `apps/executor/src/execution.ts` |
| 8 | Per-query cost | `max_execution_time` 25 s (5 s inside a connection's maximum query time when it sets one, 30–300 s, dashboard tiles up to 120 s), `max_threads` 8, `max_memory_usage` 4 GiB, `max_result_rows` 20,000, `max_result_bytes` 64 MiB, all `throw`. Not sent to a `readonly = 1` user, whose profile limits apply instead; setup warns about any that are missing | `budget-exceeded` (`HQ_EXEC_QUERY_*_LIMIT`), no ClickHouse text | `apps/executor/src/query-limits.ts`, `packages/onboard-engine/src/access-profile.ts` |
| 9 | Execution deadline | 30 s in the executor, 35 s at the gateway | `cancelled` / 504; the query is stopped on ClickHouse too | `apps/executor/src/execution.ts`, `lib/execution/executor-client.ts` |
| 10 | Result size | Protocol maximum 10,000 rows and 32 MiB; gateway reads at most 8 MiB back | `output-invalid` | data plane, `lib/execution/executor-client.ts` |
| 11 | Cancellation | Client disconnect aborts the executor call and the ClickHouse query, and frees the admission slot at once | 499 | `apps/executor/src/server.ts`, `EXECUTOR_CLICKHOUSE_SETTINGS` |

Every refusal is a closed protocol failure. None echoes ClickHouse text,
hostnames, SQL, or arguments, and the retryable ones say when to retry.

## Sizing notes

- **Per-caller limits match the executor's per-project slots** (8 and 8), so
  the gateway doesn't admit work the executor would only queue.
- **Nothing here limits by IP address.** The gateway's limits are per caller,
  project and organisation, after authentication. To blunt a flood of
  unauthenticated requests, rate-limit at your proxy.
- **Per-query limits are ClickHouse settings**, so a customer's user profile can
  constrain them further, but not loosen them past what the executor sends.

## Known gaps

| Gap | Effect | Notes |
|---|---|---|
| The executor has no rate limit of its own | Its token, body ceiling and in-flight ceiling are all that stand in front of it | Keep it off the public network. The Compose file does not publish it |
| `budget-exceeded` is HTTP 413 for REST | "Query too expensive" shares a status with "body too large" (`details.code` tells them apart) | Open |
| Discovery (`tools/list`, registry) has no gateway rate limit | Cheap and cached, but unbounded | Rate-limit at your proxy if it matters |
| The shared gateway limiter falls back to process-local limits when Postgres is unreachable | During an outage the ceiling grows with instance count again | Logged as `gateway_limiter_store_unavailable`; the executor's admission still bounds execution |

## How it's verified

Each layer has unit tests beside the file named above.
