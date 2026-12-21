---
"@hypequery/postgres": minor
---

Query calculations run on Postgres: `limitBy` (as a `row_number()` filter), the `other` bucket, share and total of non-additive measures, and nested calculations. So do nested and total measures (`measure.nested`, `measure.total`), whose `avg` reduction is floating point as on ClickHouse. Results match ClickHouse in the cross-engine parity suite.
