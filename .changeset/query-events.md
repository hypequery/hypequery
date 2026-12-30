---
"@hypequery/clickhouse": minor
---

Add `onQuery` to `createQueryBuilder()`. It is called when each statement starts, and again when it completes or fails, with the SQL, timing, row count, `queryId`, cache status and error. It covers builder queries, compiled statements, dataset queries and inserts, and never includes bound values.

It replaces the exported `logger` singleton, which is deprecated and removed in 3.0.
