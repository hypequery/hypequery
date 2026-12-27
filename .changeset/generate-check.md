---
"@hypequery/cli": minor
---

Add `hypequery generate --check` (and `generate:types --check`). It compares the generated types with the live database and exits 1 if the file is missing or doesn't match, without writing anything, so CI can catch schema drift.
