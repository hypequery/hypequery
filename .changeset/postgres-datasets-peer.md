---
"@hypequery/postgres": patch
---

Cap the `@hypequery/datasets` peer at `<1.0.0`, so installs of this release never resolve a datasets 1.0 whose query builder contract may differ.
