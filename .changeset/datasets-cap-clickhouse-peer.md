---
"@hypequery/datasets": patch
---

Cap the optional `@hypequery/clickhouse` peer at `<3.0.0`, so installs of this datasets release never resolve a future clickhouse 3.0 whose execution contract may differ.
