# @hypequery/deployment

## 0.17.1

### Patch Changes

- 164dcf0: Link to the hypequery homepage from each package README.
- Updated dependencies [164dcf0]
  - @hypequery/protocol@0.32.1

## 0.17.0

### Minor Changes

- 34c6c94: Datasets can declare multi-stage measures (RFC 0034, Proposed): a two-stage value now has one name and one definition, instead of a `nested` or `total` calculation rebuilt on every query.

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

### Patch Changes

- Updated dependencies [34c6c94]
- Updated dependencies [29208f8]
- Updated dependencies [817509a]
  - @hypequery/protocol@0.32.0

## 0.16.0

### Minor Changes

- ca72e94: The deployment data plane accepts one-hop relationship measures (RFC 0015), such as `measures: ["customer.segments"]`, exactly where the datasets planner can plan them. Before, it built the allowed measures from the queried dataset's own measures only, so every `<relationship>.<measure>` was refused as `Unknown measure`, even though `@hypequery/datasets` runs them.

  A qualified measure is accepted when the relationship is `queryable` and the target measure is a base aggregate that the join cannot inflate: any aggregation through `hasOne`, and only `countDistinct`, `approxCountDistinct`, `min`, `max`, `argMax` or `argMin` through `belongsTo`. Derived, window, shift, `merge` and SQL-backed target measures, ones whose field or fixed filter reads a further relationship, and anything through `hasMany` are refused with the reason at `$.operation.measures[i]`. Qualified measures can be ordered by and used in `having`. They are not calculation inputs.

  Under a field-visibility policy (RFC 0019), `relationship.measure` is visible when the relationship is visible and the target's own entry lists the measure. `resolveProtocolVisibleDatasetFields` returns these names in a new `relationshipMeasures` set. A record without it shows none. A hidden measure is refused as `Unknown measure`, even when the rule would also refuse it. `projectAuthorizedDeploymentContract` now keeps, on a dataset retained only to support a join, the base measures that a published dataset may select through a join. Before, it dropped them all.

  The rule is now exported from `@hypequery/protocol`: `datasetRelationshipMeasures(dataset, datasets)` lists what a dataset offers, and `relationshipMeasureRefusal(relationship, target, measure)` says why one is refused. The data plane uses it. So does the agent-safe catalog that `@hypequery/datasets` builds from a deployment contract (`projectAgentSafeCatalog`), which now lists these measures under their qualified names, as the catalog built from dataset definitions already did. That changes the catalog, and so its hash, for a dataset with a to-one relationship whose target has a selectable measure.

  Consumer-breaking: no. `ProtocolVisibleDatasetFields` gains an optional `relationshipMeasures` field, and `@hypequery/protocol` gains the two exports above and the `ProtocolRelationshipMeasure` type.

- 027f75e: Two query-scoped calculations compute a measure at a different grain from the result's rows.

  - `total` (RFC 0026): `{ name, total: { measure, of? } }` puts the measure at the coarser grain `of` on every row. For example, a product's total units go on each of its SKU × location rows. Leave out `of` for the grand total. It accepts what `share` accepts and is computed the same way, without the division. A `sum` or `count` total is a window sum. Any other aggregation is re-aggregated from source rows and joined back, so it is exact.
  - `nested` (RFC 0032, Proposed): `{ name, nested: { measure, grain, then } }` evaluates `measure` per group of the query's dimensions plus `grain`, then aggregates those values per group of the query's dimensions with `then` (`sum`, `avg`, `min` or `max`). For example, `nested: { measure: 'units', grain: ['product'], then: 'avg' }` by region is the average units per product in each region. The measure may be any visible published measure, or an earlier `filter` or `formula` output. Window and shift measures are refused. The grain may name any dimension the caller may group by, local or one hop. The inner stage applies the query's filters, segments, tenant scope and `other` bucketing. The query's dimensions plus the grain stay within `maxDimensions`.

  Both outputs are `number` columns, reported in `meta.calculations` with kind `total` or `nested`. They can be used in `having` and `orderBy`, but they are not inputs to other calculations. A non-additive `total` and every `nested` calculation need ClickHouse. Other dialects refuse them by name, and the portable executor reports them as `unsupported-capability`. The deployment data plane checks a nested grain against what the caller may group by (RFC 0019). The MCP `query_dataset` schema advertises both kinds, and the local MCP server counts a nested calculation's dimensions plus grain against its `maxDimensions`.

  With `fill: true`, an empty period's `total` and `nested` values are `null`, whatever the server's `join_use_nulls` setting. A `count` total whose `of` keeps `period` is re-aggregated and joined over a filled series, because the series counts an empty period as `0`; like a non-additive total, it needs ClickHouse.

  Fixed: a query with more than one non-additive `share` failed on ClickHouse with `Unknown expression identifier`. This included one grouped share plus a grand-total share. Joined denominator keys are now renamed, so the outer stage can read every column.

  Consumer-breaking: `ProtocolQueryCalculation`, `ProtocolCalculationKind` and `PROTOCOL_CALCULATION_KINDS` gain `total` and `nested`. `ProtocolCalculationColumn.kind` (and datasets' `DatasetCalculationColumn.kind`) may now be `total` or `nested`, and the result validator accepts both. Migration: handle the two new kinds in any exhaustive `switch` over calculation kinds. A consumer that validates results with an older `@hypequery/protocol` refuses results that carry the new kinds, so upgrade it before requesting them.

### Patch Changes

- Updated dependencies [ca72e94]
- Updated dependencies [027f75e]
  - @hypequery/protocol@0.31.0

## 0.15.1

### Patch Changes

- 7bad2d0: The authorized contract projection no longer breaks discovery when a visibility policy hides a field an event dataset's `events` declaration names (RFC 0027, RFC 0019). Before, the narrowed contract kept `events` pointing at the hidden entity, event dimension or time field, its own validator rejected it, and the caller got no catalog. Now a hidden entity or time field drops `events`, so the dataset stays discoverable without event operations for that caller. A hidden event dimension narrows the declaration to `{ entity }`. A dataset retained only to support a join no longer carries `events`.
- 7bad2d0: The data plane, the authorized contract projection and the visibility projection read and write a dataset's filter allow-list, segments and time axes through `@hypequery/protocol`'s version-neutral readers (RFC 0030). Behaviour is unchanged. A new test pins that the data plane runs semantic invocation 2 against a contract 2 release.
- Updated dependencies [7bad2d0]
  - @hypequery/protocol@0.30.0

## 0.15.0

### Minor Changes

- 4293abd: Query-scoped calculations (RFC 0026): an extension 2 dataset query can carry `calculations` — one-off `filter`, `shift`, `window`, `formula` and `compare` variants of published measures — compiled by the same planners as model-level filtered, shift, window and derived measures, so results are exact and permission-checked.

  - `@hypequery/protocol`: `validateProtocolSemanticQuery` accepts `calculations`, `limitBy` and `other` under extension 2 (the whole RFC 0026 envelope, including `rank` and `share`), and `having` may name calculation outputs. A calculated query is an invocation 2 record. Result `meta.calculations` types each output column. Cache preimages refuse calculated queries. New `ProtocolQueryCalculation`, `ProtocolFormulaNode`, `ProtocolLimitBy`, `ProtocolOtherBucket`, `ProtocolCalculationColumn` types and `PROTOCOL_CALCULATION_KINDS`.
  - `@hypequery/deployment`: the semantic data plane checks every calculation input against the caller's visible measures (a hidden one fails exactly as an unknown one), filter-calculation conditions against the caller's filters, measure kinds, and the `maxMeasures`/`maxFilters` ceilings; `orderBy` may name calculation outputs.
  - `@hypequery/datasets`: `DatasetQuery` accepts `calculations` (plus `limitBy` and `other`, refused until implemented). The dataset client and portable executor plan `filter`, `shift`, `window`, `formula` and `compare` against a query-scoped view of the dataset, apply `having`, ordering and paging in an outer stage (so `having` works on time-measure outputs too), report `meta.calculations`, and run such queries uncached. The portable executor reports planning failures as `input-invalid` (new `PortableExecutionInputError`) and kinds it cannot run yet as `unsupported-capability`.
  - `@hypequery/protocol-conformance`: new `query-calculations-v1` fixture family, announced by the TypeScript reference adapter.

- ed06db9: Event datasets and funnel operations (RFC 0027).

  - `@hypequery/datasets`: `dataset(..., { events: { entity, event? } })` declares that rows are events, with the event timestamp at `timeKey`. The declaration is published in deployment contracts, rehydrated and generated by codegen, and it appears in catalogs. `createPortableSemanticRuntime(...).executeEventOperation` runs funnels as one ClickHouse statement over the dataset's scoped source, so tenancy, row policies, enforced constraints and `FINAL` apply as they do to dataset queries. `strict` order uses a tie-safe `windowFunnel` transform and `any` order an exact array search. Both are checked against a brute-force sequence search on generated events. `prepareEventOperation` and `eventOperationErrors` expose the same planner.
  - `@hypequery/protocol`: deployment contracts 2 and 3 accept a dataset `events` declaration (`validateProtocolDatasetEvents`). Semantic invocation 1 accepts a `funnel` operation (`validateProtocolEventOperation`, `ProtocolFunnelOperation`). `ProtocolSemanticInvocation['operation']` is now `ProtocolSemanticInvocationOperation`, so code that reads an invocation's operation must handle the new kind. Invocation 2 refuses the new kind under the lowest-version rule.
  - `@hypequery/deployment`: the semantic data plane runs funnels through a new, optional `executeEventOperation` slot. Without it they are refused with `unsupported-capability`, so a dataset-only executor never receives one. Event operations are checked against the contract and the caller's visibility: the dataset declares events, fields are groupable or filterable and visible, step conditions stay off the time field, there is exactly one bounded time range of at most 731 days, the filter budget holds, and the estimated rows fit the row budget.
  - `@hypequery/protocol-conformance`: new `event-operations-v1` family, and new cases in `deployments-v2`, `deployments-v3` and `semantic-invocations-v1`/`v2`.

- 2a14baa: Retention operations (RFC 0027).

  - `@hypequery/protocol`: semantic invocation 1 accepts a `retention` operation: `start` and `return` condition lists, `grain` (`day`/`week`/`month`) and `periods` (1–52). New `ProtocolRetentionOperation`, `ProtocolRetentionCondition` and `PROTOCOL_RETENTION_COLUMNS`.
  - `@hypequery/deployment`: retention goes through `executeEventOperation` with the same contract checks as funnels. The estimated row count is cohorts × periods × breakdown groups.
  - `@hypequery/datasets`: `executeEventOperation` and `prepareEventOperation` run retention as one ClickHouse statement. An entity's cohort is the bucket of its first start event in the range, and it is retained in period p when it has a return event in bucket cohort + p. A period appears only when its whole bucket ends by the range end, so a partly covered period can't understate retention. Results are checked against directly computed cohorts on ClickHouse, including non-UTC zones, a DST change and an exclusive range end.
  - `@hypequery/protocol-conformance`: retention cases in `event-operations-v1` and `semantic-invocations-v1`/`v2`.

- a1408f9: Run `and` / `or` / `not` query filters end to end (RFC 0029). `DatasetQuery.filters` and `MetricQuery.filters` accept `{ and }`, `{ or }` and `{ not }` groups beside flat comparisons, and a flat list keeps its SQL. Each comparison is checked against the filter's allowlist with its effective operator after `not` is pushed down, and `maxFilters` counts comparisons. The portable executor runs RFC 0003 `logical` filters instead of refusing them, and the deployment data plane validates every leaf. `@hypequery/clickhouse` now renders the `notLike` operator as `NOT LIKE` instead of throwing.
- b7a8b87: Relative date ranges and filled series (RFC 0029).

  - `inDateRange` filters a time axis by a relative range: `today`, `yesterday`, `this|last week|month|quarter|year`, `last N days|weeks|…`, `month|quarter|year to date`. The dataset client resolves it once per query, in the query timezone, to a half-open `gte`/`lt` range. `last N` excludes the current period and `this` includes it. `createDatasetClient({ now })` and `createPortableSemanticExecutor({ now })` pin the clock. The protocol accepts the operator only in semantic-query filters.
  - `fill: true` on a `by` query returns every period of its bounded time range, using the window-measure series (count measures 0, others null). It is refused without a top-level range, without `by`, and with `having`.
  - The deployment data plane checks both against the contract (`inDateRange` only on the time field, with `gte`/`lt` allowed; `fill` needs one top-level bounded range). It also refuses window and shift queries without that range as `input-invalid`. Cache preimages refuse relative ranges and `fill: true`.

- d524117: Publish and select alternate time keys (RFC 0029). A dataset's `timeKeys` no longer disappear without a word at publish time: they become contract 3 `alternateTimeFields`, which makes such a deployment contract 3 under the lowest-version rule, and rehydrate back to `timeKeys`. Portable semantic queries (dataset and metric) gain `timeKey`. The deployment data plane checks it against `timeField` and the visible alternates, and puts `inDateRange`, `fill` and window/shift ranges on the selected axis. Visibility projections drop hidden alternates. Cache preimages refuse a query that names a `timeKey`.

### Patch Changes

- Updated dependencies [4293abd]
- Updated dependencies [ed06db9]
- Updated dependencies [2a14baa]
- Updated dependencies [b7a8b87]
- Updated dependencies [d524117]
- Updated dependencies [b1cd3ce]
  - @hypequery/protocol@0.29.0

## 0.14.0

### Minor Changes

- 60eb711: Publish and run deployment contract 3 (RFC 0015): segments, window and shift measures, `approxCountDistinct`, and sub-day grains (K-01).

  - `@hypequery/datasets`: `publishToCloud` and `buildProtocolDeploymentContract` emit contract 3 when a dataset uses segments, a window or shift measure, `approxCountDistinct`, or a `minute`/`hour` default grain, and contract 2 otherwise, so existing deployments keep their identity. Their return type is now `ProtocolDeploymentContractAnyVersion`. `rehydrateProtocolDeploymentContract` and the portable runtime read both versions and rebuild each feature to the SQL the authored dataset compiles. Query `segments` now reach the planner, and `between` filters arriving from the data plane are decoded. Published datasets accept every grain from `minute` to `year`. Because no contract carries a `timeGrains` restriction, a dataset that sets one must list all seven grains to publish. `buildClientContract` refuses a contract 3 deployment by name. A segment predicate that is not an `and` of comparisons is refused with `HQ_PORTABLE_SEGMENT_PREDICATE_NOT_CONJUNCTION`. `DATASET_EXECUTION_CAPABILITIES` reports TS and Python publishing and Cloud execution for all five features, and `cloudDeploymentVersion` is now 3.
  - `@hypequery/protocol`: `validateProtocolDeploymentContractAnyVersion`, `prepareProtocolDeploymentContractAnyVersion` (each version keeps its own identity domain), `validateProtocolDeploymentContractAtLowestVersion` (lowers a contract 3 with no contract 3 feature to contract 2), and the `ProtocolDeploymentContractAnyVersion` / `ProtocolDeploymentDatasetAnyVersion` types. Field visibility reads `allowedFilters` and reports the `segments` whose predicate reads only visible dimensions.
  - `@hypequery/deployment`: the semantic data plane accepts contract 2 or 3 and semantic invocations 1 or 2, and validates `segments` against the dataset, refusing a hidden segment exactly as it refuses an unknown one. Bundle verification and intake accept contract 3 bundles. `projectAuthorizedDeploymentContract` narrows contract 3 and lowers the result to contract 2 when nothing contract 3 remains visible.
  - `@hypequery/cli`: `hypequery deploy` and deployment validation accept contract 3. `onboard check` refuses one by name.

### Patch Changes

- d376f4b: Accept locally filterable dimensions in semantic invocations and emit protocol-valid canonical public messages for invocation failures.
- Updated dependencies [60eb711]
  - @hypequery/protocol@0.28.0

## 0.13.0

### Minor Changes

- 8a03109: Publish reviewed business context (summary, KPIs, glossary, conventions, caveats) to Cloud alongside the deployment contract.

  - `@hypequery/protocol`: new `BusinessContextV1` document with strict validation and a canonical identity, and deployment bundle manifest version 2, which adds a required `businessContext` file entry. Bundles without context remain version 1, so existing bundle identities are unchanged.
  - `@hypequery/datasets`: `defineBusinessContext` and `defineCloudPublication({ deployment, businessContext })`. Bare `publishToCloud(...)` exports keep working.
  - `@hypequery/deployment`: bundle verification and intake accept version 1 and version 2 bundles; verified bundles expose `businessContext`. New `deploymentBundleFiles` helper defines the shared file order for upload, intake and storage.
  - `@hypequery/cli`: `deployment:build` and `deploy` write business context into the bundle and upload it. A glossary-only change produces a new bundle and release identity.

  Deploying a version 2 bundle requires a Cloud control plane on this `@hypequery/deployment` release or later.

### Patch Changes

- Updated dependencies [8a03109]
  - @hypequery/protocol@0.27.0

## 0.12.1

### Patch Changes

- Updated dependencies [33dfaf4]
  - @hypequery/protocol@0.26.0

## 0.12.0

### Minor Changes

- d8829e6: Portable semantic queries accept `having` and `timezone` (RFC 0025), so a host running through the semantic data plane can execute what the MCP `query_dataset` tool and client contracts already advertise.

  - `@hypequery/protocol`: `validateProtocolSemanticQuery` accepts `having` (dataset queries; each condition names a selected measure, with a numeric comparison) and `timezone` (RFC 0018's pinned registry) under extensions 1 and 2. New `ProtocolHavingCondition` and `ProtocolHavingComparisonOperator` types. Cache preimages refuse a non-empty `having` or a non-UTC `timezone` rather than leave them out of the key; `"UTC"` normalizes as if absent, so no existing preimage changes.
  - `@hypequery/deployment`: the semantic data plane counts `having` conditions against `maxFilters` together with filters and enforced constraints, refuses a `timezone` on a dataset with no visible time field, and refuses `having` on a hidden measure exactly as it refuses selecting one.
  - `@hypequery/datasets`: the portable executor passes `having` and `timezone` to the dataset client.

### Patch Changes

- Updated dependencies [d8829e6]
  - @hypequery/protocol@0.25.0

## 0.11.2

### Patch Changes

- Updated dependencies [17ffe2b]
  - @hypequery/protocol@0.24.2

## 0.11.1

### Patch Changes

- Updated dependencies [21171cf]
  - @hypequery/protocol@0.24.1

## 0.11.0

### Minor Changes

- f103760: Add `isNull` and `isNotNull` comparisons, which take no value (RFC 0023), so
  "has a churn date" is `churned_at IS NOT NULL` rather than a sentinel range. A
  protocol comparison using one is `{ kind: 'comparison', operator: 'isNotNull',
left }` with no `right`; a client query filter is `{ field, operator: 'isNull' }`
  with no `value`. Validators reject a value on them and accept any field type.
  Measure fixed filters and segments can use them directly, including through the
  new `isNull(field)` and `isNotNull(field)` helpers (also re-exported by
  `@hypequery/serve`). Caller query filters are opt-in: a filter allows them only
  when its `operators` list names them, so default operator lists, and the
  identity of every existing deployment and client contract, are unchanged. The
  deployment data plane, the MCP dataset guide and the generated client input
  types support them, and the conformance corpus pins the new cases. Upgrade
  every consumer before publishing a contract that uses them: earlier validators
  reject the new operators.

### Patch Changes

- Updated dependencies [24f82d5]
- Updated dependencies [f103760]
  - @hypequery/protocol@0.24.0

## 0.10.2

### Patch Changes

- Updated dependencies [5c6c96c]
  - @hypequery/protocol@0.23.0

## 0.10.1

### Patch Changes

- Updated dependencies [ffc2610]
  - @hypequery/protocol@0.22.0

## 0.10.0

### Minor Changes

- e0f9c6e: Add field visibility and enforced constraints (RFC 0019). `@hypequery/protocol` exports `validateProtocolFieldVisibility` and `resolveProtocolVisibleDatasetFields`. The semantic data plane accepts `resolveFieldVisibility` and `resolveConstraints`: hidden datasets and fields are refused exactly like unknown ones (before access and tenant checks), joins over hidden keys are hidden, and provider-enforced comparisons are ANDed onto every call within the dataset's filter ceiling. `DeploymentSemanticContextInput` names the input every context resolver receives. `projectAuthorizedDeploymentContract` takes a `visibility` option so discovery advertises only what execution accepts.

### Patch Changes

- Updated dependencies [9d97163]
- Updated dependencies [e0f9c6e]
- Updated dependencies [cbf8691]
- Updated dependencies [e32fa97]
  - @hypequery/protocol@0.21.0

## 0.9.6

### Patch Changes

- Updated dependencies [d1e4194]
  - @hypequery/protocol@0.20.0

## 0.9.5

### Patch Changes

- Updated dependencies [489a658]
  - @hypequery/protocol@0.19.0

## 0.9.4

### Patch Changes

- Updated dependencies [a8e502e]
  - @hypequery/protocol@0.18.0

## 0.9.3

### Patch Changes

- Updated dependencies [cc877bc]
  - @hypequery/protocol@0.17.0

## 0.9.2

### Patch Changes

- Updated dependencies [74f4843]
- Updated dependencies [5d798f4]
- Updated dependencies [1ddd78b]
- Updated dependencies [2ddef5b]
  - @hypequery/protocol@0.16.0

## 0.9.1

### Patch Changes

- Updated dependencies [827d32c]
- Updated dependencies [8dcaf88]
- Updated dependencies [9c5275b]
- Updated dependencies [384b808]
- Updated dependencies [83d601f]
- Updated dependencies [39ef77a]
  - @hypequery/protocol@0.15.0

## 0.9.0

### Minor Changes

- f4b30e1: Build deployment bundles from the canonical deployment contract. `hypequery deployment:build` writes dataset definitions and derived measures without query entrypoints or runtime artifacts. Named queries and standalone metrics remain local. `api.deploymentContract()` is the sole contract source, and bundle verification accepts that contract directly. Remove obsolete build flags, JSON output mode, prebuilt `deploy --release` mode, and customer-handler runtime machinery. Bundle verification requires canonical deployment JSON, and the filesystem store preserves declared source snapshots when persisting a bundle.
- f4b30e1: Serve datasets from the deployment contract. The semantic data plane, operation validation, authorization projection, and portable executor all consume this contract. Standalone metric targets are not deployed. `AuthorizedDeploymentProjection.advertised` is removed; `queryable` now determines whether a dataset appears in the catalog.

### Patch Changes

- Updated dependencies [3eeebb2]
- Updated dependencies [623136a]
  - @hypequery/protocol@0.14.0

## 0.8.0

### Minor Changes

- bab2476: Add `projectAuthorizedDeploymentContract()`, which narrows a deployment contract
  to what one principal may see, plus the `satisfiesDeploymentAccess()` and
  `isDeploymentEndpointAuthorized()` predicates it is built from.

  It returns `{ contract, advertised, queryable }`, which are three different
  things and all three are needed. `contract` is the narrowed contract, still
  holding any dataset retained only to support a join or a named query.
  `advertised` is what belongs in the catalog. `queryable` is what may be named as
  a `query_dataset` target.

  `advertised` is narrower than `contract.datasets` because
  `projectAgentSafeCatalog` and `rehydrateProtocolDatasets` enumerate every
  dataset they are handed and neither consults an endpoint, so advertising the
  whole contract would disclose a supporting dataset's dimensions and measures to
  a principal with no access to it. `queryable` is narrower than `advertised`
  because a deployment authorizes a dataset and each of its metrics through
  separate endpoint policies: a principal can hold a metric on a dataset it may
  not query directly, and collapsing the two would either offer a target execution
  refuses or hide a metric it would run.

  A dataset reached only through its own metrics is also narrowed to what those
  metrics expose — their declared dimensions and filters, the measures their
  expressions can bind to, and the time field the planner needs. Execution already
  confines a metric call to that surface, so advertising the containing dataset
  whole would describe fields the caller was never granted. A dataset that something the principal can query joins to, across one queryable
  hop, keeps its _dimensions_, because a join carries exactly those — each groupable one as `<relationship>.<name>`, each
  filterable one under the full operator set — so they are genuinely reachable and
  dropping one would both invalidate a metric declaring it across the join and
  advertise less than execution accepts. Its measures and declared filters narrow
  like any other, because a join never made them reachable. How much reach depends on the route: a directly
  queryable dataset grants all of a target's dimensions, while a dataset the
  principal holds only a metric on grants only the qualified dimensions that
  metric declares, because `narrowToMetric` confines the call to those. Reach does
  not compound either — `resolveDataset` does not recurse, so a second-hop dataset
  stays in the contract for the chain to validate and is stripped like any other
  unreachable one, and a relationship that is not queryable carries no reach at
  all.

  Rehydrate `contract` so relationship targets still resolve, then pass
  `advertised` as the registry and `queryable` as `queryableDatasets`.

  Discovery and execution have to agree about who may reach what. The semantic
  data plane already decides that per call from the endpoint policy on the target;
  a gateway listing tools has to make the same decision across the whole contract,
  before any call exists. Restating the rule there would put an authorization
  predicate in two packages, and the copy that drifts is the one that leaks.

  The projection narrows and never widens, so feeding the result to catalog
  projection, schema compilation, or rehydration cannot advertise something
  execution would refuse. A metric is filtered on its own endpoint rather than its
  dataset's, because that is what the data plane resolves it against — a metric
  can be reachable on a dataset the principal cannot address, and unreachable on
  one it can.

  A dataset needed to keep the result coherent — the target of a relationship, or
  the dataset a retained named query plans over — is kept without its endpoint or
  metrics rather than dropped. Dropping it would invalidate any metric declaring a
  dimension across that relationship, and would advertise less than the data plane
  permits, since a one-hop join is governed by the endpoint of the dataset being
  queried rather than the target's. That is deliberate and it is what the data
  plane already permits: a supporting dataset's fields stay reachable as
  `<relationship>.<field>` on the dataset that joins to it, and hiding them would
  advertise less than execution accepts. What the split prevents is the target
  being offered as a target. An absent endpoint is read as unreachable rather than
  unguarded, and the contract is revalidated before it is returned.

- b0911ce: Add portable native execution of a semantic invocation (decision 0005).

  `createPortableSemanticExecutor()` in `@hypequery/datasets` resolves a dataset
  or metric from the validated active contract, rebuilds its catalog, and plans
  the query with the existing semantic planner. No customer module is loaded and
  no isolated runtime is required, so a bundle answers dataset and metric calls
  without a separately loaded MCP config. It applies the resolved tenant,
  propagates deadlines and cancellation to the database request, and byte-limits
  the result. A request the deadline aborts is reported as the budget it overran
  rather than as the driver's generic failure, so a caller can tell a query that
  ran out of time — worth retrying with less — from a broken or unreachable one.

  A resolved tenant that the rebuilt dataset has no field to scope by is refused
  before a query is built. That is the one failure that is otherwise silent: the
  runtime accepts the tenant, the planner emits no predicate, and the query reads
  every tenant while each layer believes tenancy was enforced. Contract validation
  already refuses to publish that shape, but the executor is exported on its own
  and typed structurally, so it cannot assume a caller went through the validator.

  A target portable execution cannot reproduce fails closed with
  `unsupported-capability` rather than being approximated — a derived metric,
  whose symbolic expression contract v1 does not carry until `CORE-17`. A single
  such metric no longer makes the rest of a deployment unexecutable:
  `rehydrateProtocolDatasets` gains `onUnsupportedMetric: 'skip'`, and the
  requested target is refused at the point of use instead.

  The deployment data plane now honours a failure category an injected executor
  claims for itself, from a fixed allow-list, so a capability gap is reported as
  one rather than as a broken query. A claim is granted by an explicit marker on
  the error rather than by its shape: a provider or library exception that happens
  to carry a generic `category` — a `not-found` from an HTTP client, say — cannot
  put its own message in front of a caller or decide whether the call is retried.
  An executor that claims nothing, that claims a category it may not (such as
  `forbidden`), or that never opted in, still reports `executor-failed` with the
  generic message. `PortableExecutionTenantError` joins the exported unsupported
  and budget errors that carry the marker.

  Deadline expiry and caller cancellation now settle execution independently of
  adapter cooperation while also aborting the underlying request. An adapter
  that ignores cancellation cannot return a successful response after the deadline
  or keep the invocation pending indefinitely.

- 8088e71: Add `createDeploymentSemanticDataPlane()`, semantic invocation beside
  named-query execution. A dataset or metric call now runs the same enforcement
  sequence a named query does: select the active generation, resolve the target
  and its endpoint policy from the validated contract, authenticate, enforce roles
  and scopes, resolve tenant, apply the most restrictive budget, validate the
  operation, execute, then validate the result.

  Execution is injected — this decides whether a call is allowed and what it may
  ask for, not how it runs. The bounds it computed are enforced against what the
  executor returned, so an executor cannot widen them: a result over the effective
  row or response-byte budget, one carrying more rows than the caller's own
  `limit` asked for, or one serving a different activation than the one selected,
  is refused rather than returned. Failures carry the portable
  `ProtocolSemanticInvocationFailure` categories, and
  `toProtocolSemanticInvocationFailure()` projects one onto the closed record
  without unwrapping a cause into it.

  Every ceiling a dataset declared binds, not only the `maxResultSize` that
  reaches the row budget: `maxDimensions`, `maxMeasures`, and `maxFilters` are
  published in the contract so a gateway can apply them, and each now tightens the
  corresponding server default rather than being dropped.

  Operation validation is contract-driven, so a gateway can reject a bad
  invocation without loading any of the deploying application's code:
  non-groupable dimensions, undeclared measures, filters outside a field's
  declared operator list, filters whose compared value is anything but a literal,
  unsupported grains, over-budget limits, and relationship paths deeper than one
  hop are all refused. Checking both operands of a comparison matters twice over:
  a right-hand reference addresses a field this layer never matched against the
  contract, and leaving it to the executor reports a caller's mistake as a
  deployment capability gap. A joined field carries
  its target's `groupable` and `filterable` flags separately, so a relationship
  neither hides a filterable field that cannot be grouped nor exposes one the
  target declared unfilterable.

### Patch Changes

- Updated dependencies [f639bd4]
- Updated dependencies [0ba2fa6]
  - @hypequery/protocol@0.13.0

## 0.7.5

### Patch Changes

- Updated dependencies [abd39a9]
- Updated dependencies [969bea6]
- Updated dependencies [7a1a5c6]
  - @hypequery/protocol@0.12.0

## 0.7.4

### Patch Changes

- Updated dependencies [5d45045]
  - @hypequery/protocol@0.11.1

## 0.7.3

### Patch Changes

- Updated dependencies [920878a]
- Updated dependencies [643abff]
  - @hypequery/protocol@0.11.0

## 0.7.2

### Patch Changes

- e370da0: Refresh every npm package page with a concise README and complete HypeQuery homepage and repository metadata.
- Updated dependencies [e370da0]
  - @hypequery/protocol@0.10.2

## 0.7.1

### Patch Changes

- Updated dependencies [6a95ba5]
  - @hypequery/protocol@0.10.1

## 0.7.0

### Minor Changes

- 24e0bd5: Capture, verify, upload, and receive multi-file project source snapshots with deployment bundles, including the API entrypoint and optional Git revision provenance.

### Patch Changes

- Updated dependencies [24e0bd5]
  - @hypequery/protocol@0.10.0

## 0.6.0

### Minor Changes

- ce908d8: Add asynchronous, snapshot-specific environment resolution to the reference
  Node worker factory so providers can isolate deployment credentials without
  mutating shared process state.

## 0.5.1

### Patch Changes

- Updated dependencies [04abd3c]
  - @hypequery/protocol@0.9.0

## 0.5.0

### Minor Changes

- 7097da6: Add generation-pinned deployment host assembly, bounded Fetch and Node data-plane adapters, duplicate-aware JSON schema parsing, activation-triggered reconciliation, and a reference filesystem host lifecycle.

### Patch Changes

- Updated dependencies [7097da6]
  - @hypequery/protocol@0.8.0

## 0.4.0

### Minor Changes

- 9a8ac57: Add a reusable protocol schema-value parser and provider-neutral deployment data-plane execution with bounded schema application, access and tenant policy enforcement, portable implementation adapters, typed SQL bindings, and activation-pinned supervised runtime dispatch. Reject ambiguous duplicate named-query routes in deployment contracts.

### Patch Changes

- Updated dependencies [9a8ac57]
  - @hypequery/protocol@0.7.0

## 0.3.0

### Minor Changes

- 3de49ce: Add a provider-neutral deployment HTTP control plane with authenticated target
  activation, current-state and bounded-history reads, and streaming Fetch and
  Node adapters.
- eb5faec: Add active-release runtime materialization with closed-bundle revalidation,
  copy-on-read artifacts, deterministic query bindings, and activation stability
  checks.
- 35af6f4: Add readiness-gated runtime supervision with atomic generation switching,
  in-flight draining, named-query invocation, and a reference Node worker factory.

## 0.2.0

### Minor Changes

- 268818b: Add target-scoped deployment activation with immutable history, atomic
  compare-and-swap semantics, rollback support, and a filesystem reference
  registry.
- 7afcf16: Add a content-addressed filesystem submission store with atomic publication,
  safe idempotent replay, stored-state verification, and partial-write recovery.

### Patch Changes

- Updated dependencies [268818b]
  - @hypequery/protocol@0.6.0
