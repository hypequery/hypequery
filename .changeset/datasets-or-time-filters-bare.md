---
'@hypequery/datasets': patch
---

Time filters inside an `or` group compare the bare time-key column in every alternative, not just the first, so an index on the time key applies to the whole condition on engines that bind converted values (Postgres). ClickHouse SQL is unchanged.
