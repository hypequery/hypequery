---
"@hypequery/datasets": major
"@hypequery/postgres": minor
---

`minute` and `hour` period labels are ISO 8601 text with the query timezone's offset, such as `2026-10-25T02:00:00+02:00`, and `day` labels are dates, such as `2026-10-25`. Before, all three were local times without an offset (`2026-10-25 02:00:00`), so the hour repeated when clocks go back had one label for two rows, and `new Date(period)` depended on the reader's timezone. `week` and longer labels are unchanged. ClickHouse and Postgres return the same text.

Rows still come back in time order. In Arrow results, a `minute` or `hour` period is now a string column and a `day` period a date column, instead of date-times.

Consumer-breaking: the `period` text changes for `minute`, `hour` and `day`, with no type change. Migration: parse it with `new Date(period)` instead of slicing fixed positions, clear results stored under the old labels, and update MCP servers that read this one over `--client-contract-url` first.
