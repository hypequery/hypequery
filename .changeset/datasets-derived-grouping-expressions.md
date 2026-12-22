---
"@hypequery/datasets": patch
---

The derived-metric GROUP BY check accepts the expression behind an intended alias, so engines that group by the aliased expression (Postgres) pass it.
