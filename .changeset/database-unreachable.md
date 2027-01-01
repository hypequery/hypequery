---
"@hypequery/serve": minor
---

Dataset and metric endpoints answer 503 with the new error type `DATABASE_UNREACHABLE` when ClickHouse or Postgres can't be reached. They used to answer 500 `INTERNAL_SERVER_ERROR`. The driver's message is still kept out of the response and passed to `onError`. `CLICKHOUSE_UNREACHABLE` is deprecated: it stays in `ServeErrorType` for handlers that throw it, and is removed in 2.0.
