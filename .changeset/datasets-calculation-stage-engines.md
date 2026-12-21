---
"@hypequery/datasets": minor
---

Query calculations and nested/total measures are no longer ClickHouse-only. An engine opts in through two new optional dataset SQL rules (`@hypequery/datasets/internal`): `calculationStage` enables `limitBy`, the `other` bucket, joined share and total denominators and nested calculations, and `multiStageMeasures` enables nested and total measures (RFC 0034). Statements the calculation stage composes are now re-bound in the outer statement on engines with numbered placeholders, and the `other` bucket and NULL-safe joins are spelled through the dialect. ClickHouse SQL is unchanged.

Consumer-breaking: no
