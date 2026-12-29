---
"@hypequery/datasets": major
---

Remove the semantic backend path, deprecated since 0.x. `createDatasetClient()` now requires `queryBuilder`.

Removed: the `backend` option, `createInMemoryBackend()`, and the types `SemanticBackend`, `SemanticBackendResult`, `PlanNode`, `SemanticAggregationPlan`, `SemanticDimensionPlan`, `SemanticGrainPlan`, `InMemoryTable` and `InMemoryTables`. `SemanticExpression` stays, because formulas use it, and is no longer deprecated.

Consumer-breaking: `createDatasetClient({ backend })`, `createInMemoryBackend()` and the plan types are removed. Migration: pass your query builder with `createDatasetClient({ queryBuilder: db })`. In tests, use a ClickHouse server or a query builder whose adapter returns the rows the test needs.
