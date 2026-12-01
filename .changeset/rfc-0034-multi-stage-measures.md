---
'@hypequery/protocol': minor
'@hypequery/datasets': minor
'@hypequery/deployment': minor
'@hypequery/mcp': minor
---

Datasets can declare multi-stage measures (RFC 0034, Proposed): a two-stage value now has one name and one definition, instead of a `nested` or `total` calculation rebuilt on every query.

- `measure.nested(input, { grain, then })` evaluates `input` per the query's grouping plus `grain`, then reduces those values with `then` (`sum`, `avg`, `min` or `max`). `measure.nested('units', { grain: ['sku'], then: 'max' })` is the busiest SKU's units in each group. `timeGrain: 'day'` also groups the first stage by day, for "average daily revenue per month". `fillTimeGrain: true` counts days with no rows as 0 (sum or count inputs, with one bounded time range).
- `measure.total(input, { keep })` or `{ exclude }` puts `input` at a coarser grouping on every row. `measure.total('units', { keep: ['product'] })` is each product's units, whatever else the query groups by. `keep: []` is the grand total.
- They chain: a nested or total measure may read another one, directly or through a derived measure, up to three deep. Cycles are refused when the dataset is defined.
- Every stage reads one scoped population (tenant, row policies, enforced constraints, filters, segments). No stage reads the source table, so none can see another tenant's rows.
- Query calculations read them like any measure. `formula`, `rank`, `share`, `total` and `nested` work, and `shift`, `compare`, `trailing` and `toDate` windows re-evaluate every stage over the earlier period's or the window's rows. A `cumulative` window, a `filter` calculation and `other` ranking refuse them by name.
- Contract 3 gains `kind: "nested"` and `kind: "total"` records, and the contract 3 feature registry gains `nestedMeasures` and `totalMeasures`. A deployment that declares neither keeps its version, bytes and identity.
- RFC 0019: a nested or total measure is visible only when every dimension it groups by is visible (and the time field, with a `timeGrain`).
- Catalogs, the agent-safe projection, MCP `get_dataset_schema` and the MCP dataset guide list them with their kind and grouping. The deployment data plane accepts them as `window` inputs, except `cumulative`, and refuses them as `other` rankings.
- ClickHouse only in this version. Other dialects and the backend execution path refuse them by name. Python parity is a follow-up; until then Python's contract validator refuses a deployment that declares one.

Consumer-breaking: `ProtocolDeploymentMeasureV3` may now be a `ProtocolDatasetNestedMeasure` or `ProtocolDatasetTotalMeasure`, and `ProtocolContract3Feature` gains `nestedMeasures` and `totalMeasures`. In `@hypequery/datasets`, `DatasetMeasureDefinition` gains `NestedMeasureDefinition` and `TotalMeasureDefinition`, catalog measure `kind` may be `nested` or `total`, and `splitDatasetMeasures` returns a `multiStage` record. Migration: handle the new kinds in any exhaustive `switch` over measure kinds or `Record` over contract 3 features. A contract 3 consumer on an older `@hypequery/protocol` refuses a deployment that declares one, so upgrade it (for hypequery Cloud, deployment intake) before publishing such a model.
