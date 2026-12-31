---
"@hypequery/clickhouse": patch
---

Fix `settingsPolicy: { mode: 'enforce' }` rejecting dataset queries that read their source with `FINAL`. The default allowlist was missing `optimize_move_to_prewhere_if_final`, which datasets sends with them. It now also allows `do_not_merge_across_partitions_select_final` and `count_distinct_implementation`.
