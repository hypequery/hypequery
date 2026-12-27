---
"@hypequery/clickhouse": minor
"@hypequery/cli": minor
---

Type inserts from the table's column defaults. `hypequery generate` now also writes `IntrospectedColumnDefaults`; pass it as the second type argument, `createQueryBuilder<IntrospectedSchema, IntrospectedColumnDefaults>(...)`. Inserts can then leave out `DEFAULT` columns, and can't set `MATERIALIZED` or `ALIAS` columns, whose values ClickHouse silently ignores or rejects. `EPHEMERAL` columns are accepted through `.columns([...])`. Without the second argument nothing changes. New projects from `hypequery init` pass it.
