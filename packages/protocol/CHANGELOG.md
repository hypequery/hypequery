# @hypequery/protocol

## 0.32.1

### Patch Changes

- 164dcf0: Link to the hypequery homepage from each package README.

## 0.32.0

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

- 29208f8: Review fixes for nested and total measures (RFC 0034):

  - **`removeFilters` on total measures.** `measure.total('units', { exclude: ['region'], removeFilters: true })` ignores the caller's filters on the dimensions the total drops: every dimension but `keep`, or `exclude`. A modelled share of all regions then stays a share of all regions when a dashboard filters to one. Filters on kept dimensions and on the time key still apply, as do tenant scope, row policies, enforced constraints and segments. A query that reads such a total under enforced constraints runs uncached, because a filter and an identical constraint no longer select the same rows.
  - **A total must group by what it keeps.** A query that selects a `keep` total without grouping by every kept dimension is refused, instead of silently returning a coarser number. `keep: []` stays the grand total.
  - **A `timeGrain` coarser than the query's buckets is refused**, for example `timeGrain: 'day'` with `by: 'hour'`.
  - **The `other` row.** A nested measure's grain on a dimension bucketed by `other` now groups by the bucketed value, as a query-level `nested` calculation does. Moving a question from one to the other no longer changes the Other row.
  - MCP `get_dataset_schema` lists `removeFilters`.

  Consumer-breaking: `ProtocolDatasetTotalMeasure` gains an optional `removeFilters: true`. A consumer that evaluates total measures must apply it; one that ignores it returns a filtered total where the model asks for an unfiltered one. Migration: honour `removeFilters` as RFC 0034 describes, or refuse contracts that set it.

- 817509a: Security fix: field SQL can no longer read rows outside a dataset's tenant scope (RFC 0033).

  A dimension's or measure's `sql` is emitted inside a query whose tenant filter, enforced constraints and row policies apply to the dataset's source. A subquery or table reference in that SQL read rows those predicates exclude. Field SQL now reads only the current row of its dataset's own source. `dataset()`, `assertDeployable`, `buildProtocolDeploymentContract` and protocol deployment validation all refuse:

  - `SELECT`, `WITH`, `FROM`, `JOIN`, `UNION` and other query clauses, so subqueries, CTEs and table functions are refused;
  - a table after `IN` (`x IN t`, `x IN (t)`), and the function forms of `in`;
  - `dictGet` and other `dict*` functions, `joinGet`, `file`, `getSetting`, `arrayJoin`, `neighbor`, `runningDifference`, `runningAccumulate` and `COLUMNS`;
  - aliases (`AS` outside `CAST`, and implicit aliases), `?` placeholders, `#` comments and malformed numbers;
  - column qualifiers other than the dataset's own table or SQL-source alias;
  - a column the SQL reads that its `dependencies` don't declare. A lambda parameter is exempt only inside its own lambda. This check runs when dependencies are declared, and deployment requires them.

  A SQL source (RFC 0028) on a dataset with a `tenantKey` must now keep every row under its own tenant. It may not use subqueries or CTEs. Each `UNION ALL` branch reads one table, with no join other than `ARRAY JOIN`. Windows, totals, row limits, `neighbor` and the other block-row functions (quoted or not), and the function forms of `in` are refused. Every branch passes the tenant column through as a plain column at the same position, and no branch may select `*` or `t.*`, whose expansion would move that position. Separately, `x IN (t)` now counts as a table reference in every SQL source.

  Errors name the field and the offending token, for example `dimension "tier" sql uses SELECT.` In contracts, an envelope failure is `HQ_QUERY_IMPLEMENTATION_INVALID_VALUE` at the field's `sql` path. An undeclared column is `HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE` at `dependencies`. A foreign qualifier is `HQ_DEPLOYMENT_INVALID_REFERENCE`. A scoped SQL source failure is `HQ_DEPLOYMENT_INVALID_VALUE` at `source.sql`.

  **Migration.** Models that deploy today may now be refused. Read another table through a relationship. Use a SQL-sourced dataset (one `SELECT` per table, combined with `UNION ALL`). Compare against totals with a `total` or `nested` query calculation. Move dictionary lookups into a view or a materialized column. Write `tupleElement(t, 'f')` instead of `t.f` on tuple columns. Quote a column named like a refused keyword.

  New protocol exports: `analyzeProtocolFieldSql`, `protocolFieldSqlQualifiers`, the types `ProtocolFieldSqlAnalysis`, `ProtocolFieldSqlAnalysisOptions` and `ProtocolFieldSqlRefusal`, and `analyzeProtocolSqlSource`'s optional `scopedColumns` option (`ProtocolSqlSourceAnalysisOptions`). `@hypequery/protocol-conformance` adds the `field-sql-v1` fixture family.

  Consumer-breaking: `ProtocolSqlSourceRefusal` gains `scoped-subquery`, `scoped-join`, `scoped-cross-row` and `scoped-projection`, so an exhaustive map over it needs four entries. `validateProtocolSqlExpression` and the deployment validators refuse field SQL and tenant-scoped SQL sources they accepted before, including stored releases on load. Migration: add messages for the new refusal reasons, and change refused models as described above.

## 0.31.0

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

## 0.30.0

### Minor Changes

- 7bad2d0: RFC 0030 version-neutral readers and deployment-target acceptance.

  - Readers that take a contract 2 or contract 3 dataset: `datasetAllowedFilters` (`filters` or `allowedFilters`), `withDatasetAllowedFilters`, `datasetSegments`, `datasetTimeAxes` (`timeField`, then `alternateTimeFields`) and `datasetGrains`. They also accept an RFC 0006 dataset contract.
  - Invocation selection: `semanticInvocationVersion(operation)` returns 1 or 2 under the lowest-version rule (the logic `validateProtocolSemanticInvocationV2` used privately), `semanticInvocation2Features(operation)` names what forced 2, and `toSemanticInvocation(operation, { target, … })` wraps an operation in a validated invocation at that version.
  - Target acceptance: `datasetContract3Features`, `deploymentContract3Features`, `PROTOCOL_CONTRACT_3_FEATURES` and `PROTOCOL_CONTRACT_3_FEATURE_LABELS` name what forces contract 3, from the contract alone. `validateProtocolDeploymentTargetAccepts` parses a target's `accepts` advertisement, with `DEFAULT_PROTOCOL_DEPLOYMENT_TARGET_ACCEPTS` (`deploymentContract: [2]`, `semanticInvocation: [1]`, `bundle: [1, 2]`) for anything absent. `checkProtocolDeploymentTargetAcceptance` reports a contract or bundle version the target refuses, with the datasets and features that forced it.
  - The contract 3 validator's lowest-version check now uses the same feature registry. Behaviour is unchanged.

  Consumer-breaking: no. Every export is new; no existing type, export or behaviour changes.

## 0.29.0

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

- b7a8b87: Relative date ranges and filled series (RFC 0029).

  - `inDateRange` filters a time axis by a relative range: `today`, `yesterday`, `this|last week|month|quarter|year`, `last N days|weeks|…`, `month|quarter|year to date`. The dataset client resolves it once per query, in the query timezone, to a half-open `gte`/`lt` range. `last N` excludes the current period and `this` includes it. `createDatasetClient({ now })` and `createPortableSemanticExecutor({ now })` pin the clock. The protocol accepts the operator only in semantic-query filters.
  - `fill: true` on a `by` query returns every period of its bounded time range, using the window-measure series (count measures 0, others null). It is refused without a top-level range, without `by`, and with `having`.
  - The deployment data plane checks both against the contract (`inDateRange` only on the time field, with `gte`/`lt` allowed; `fill` needs one top-level bounded range). It also refuses window and shift queries without that range as `input-invalid`. Cache preimages refuse relative ranges and `fill: true`.

- d524117: Publish and select alternate time keys (RFC 0029). A dataset's `timeKeys` no longer disappear without a word at publish time: they become contract 3 `alternateTimeFields`, which makes such a deployment contract 3 under the lowest-version rule, and rehydrate back to `timeKeys`. Portable semantic queries (dataset and metric) gain `timeKey`. The deployment data plane checks it against `timeField` and the visible alternates, and puts `inDateRange`, `fill` and window/shift ranges on the selected axis. Visibility projections drop hidden alternates. Cache preimages refuse a query that names a `timeKey`.
- b1cd3ce: SQL-sourced datasets (RFC 0028, proposed). A dataset's `source` can now be one read-only ClickHouse `SELECT`, written as `{ sql, dependencies, columns }`. This lets you model derived tables such as a `UNION ALL` activity stream. The SQL is checked when the dataset is defined: one statement, no settings, table functions, comments or parameters, and dependencies that match the tables it reads. Queries read it as a derived table aliased as the dataset, so tenant scoping and filters apply as they do for a table, and a `FINAL` inside the SQL pins `optimize_move_to_prewhere_if_final = 0`.

  `@hypequery/protocol` accepts the source in dataset and deployment contracts (`{ kind: 'sql', dialect: 'clickhouse', … }`) and exports `analyzeProtocolSqlSource` and `validateProtocolSqlSource`. `ProtocolDatasetContract.source` widens to `string | ProtocolSqlSource`. Python doesn't support SQL sources yet and rejects them.

  `hypequery onboard check` checks a SQL-sourced dataset's dependencies, not its alias, for missing tables, and skips its relationships in join checks.

## 0.28.0

### Minor Changes

- 60eb711: Publish and run deployment contract 3 (RFC 0015): segments, window and shift measures, `approxCountDistinct`, and sub-day grains (K-01).

  - `@hypequery/datasets`: `publishToCloud` and `buildProtocolDeploymentContract` emit contract 3 when a dataset uses segments, a window or shift measure, `approxCountDistinct`, or a `minute`/`hour` default grain, and contract 2 otherwise, so existing deployments keep their identity. Their return type is now `ProtocolDeploymentContractAnyVersion`. `rehydrateProtocolDeploymentContract` and the portable runtime read both versions and rebuild each feature to the SQL the authored dataset compiles. Query `segments` now reach the planner, and `between` filters arriving from the data plane are decoded. Published datasets accept every grain from `minute` to `year`. Because no contract carries a `timeGrains` restriction, a dataset that sets one must list all seven grains to publish. `buildClientContract` refuses a contract 3 deployment by name. A segment predicate that is not an `and` of comparisons is refused with `HQ_PORTABLE_SEGMENT_PREDICATE_NOT_CONJUNCTION`. `DATASET_EXECUTION_CAPABILITIES` reports TS and Python publishing and Cloud execution for all five features, and `cloudDeploymentVersion` is now 3.
  - `@hypequery/protocol`: `validateProtocolDeploymentContractAnyVersion`, `prepareProtocolDeploymentContractAnyVersion` (each version keeps its own identity domain), `validateProtocolDeploymentContractAtLowestVersion` (lowers a contract 3 with no contract 3 feature to contract 2), and the `ProtocolDeploymentContractAnyVersion` / `ProtocolDeploymentDatasetAnyVersion` types. Field visibility reads `allowedFilters` and reports the `segments` whose predicate reads only visible dimensions.
  - `@hypequery/deployment`: the semantic data plane accepts contract 2 or 3 and semantic invocations 1 or 2, and validates `segments` against the dataset, refusing a hidden segment exactly as it refuses an unknown one. Bundle verification and intake accept contract 3 bundles. `projectAuthorizedDeploymentContract` narrows contract 3 and lowers the result to contract 2 when nothing contract 3 remains visible.
  - `@hypequery/cli`: `hypequery deploy` and deployment validation accept contract 3. `onboard check` refuses one by name.

## 0.27.0

### Minor Changes

- 8a03109: Publish reviewed business context (summary, KPIs, glossary, conventions, caveats) to Cloud alongside the deployment contract.

  - `@hypequery/protocol`: new `BusinessContextV1` document with strict validation and a canonical identity, and deployment bundle manifest version 2, which adds a required `businessContext` file entry. Bundles without context remain version 1, so existing bundle identities are unchanged.
  - `@hypequery/datasets`: `defineBusinessContext` and `defineCloudPublication({ deployment, businessContext })`. Bare `publishToCloud(...)` exports keep working.
  - `@hypequery/deployment`: bundle verification and intake accept version 1 and version 2 bundles; verified bundles expose `businessContext`. New `deploymentBundleFiles` helper defines the shared file order for upload, intake and storage.
  - `@hypequery/cli`: `deployment:build` and `deploy` write business context into the bundle and upload it. A glossary-only change produces a new bundle and release identity.

  Deploying a version 2 bundle requires a Cloud control plane on this `@hypequery/deployment` release or later.

## 0.26.0

### Minor Changes

- 33dfaf4: Client contracts can carry field metadata: a field's annotations may now include `synonyms`, `examples`, `format`, `unit` and `currency` (RFC 0018 amendment, 5 November 2026), the same vocabulary the deployment contract already validates. The MCP HTTP bridge returns it with each endpoint profile from `get_dataset_schema`, so agents served from a Python backend or Cloud see the synonyms, example values and units that local mode already shows.

  Field metadata is negotiated so released consumers keep working. Validators before this release reject the new members, so producers emit them only to a discovery request whose `x-hypequery-client-features` header names `field-metadata`; the MCP bridge sends it. `@hypequery/protocol` adds `CLIENT_CONTRACT_FEATURES_HEADER`, `acceptsClientFieldMetadata`, `parseClientContractFeatures` and `withoutClientFieldMetadata` (the reduced view for consumers that did not ask), and the `ClientAnnotationText` type. `buildClientContract` gains `fieldMetadata` (off by default): a Cloud or host discovery route sets it from the request header. Both views share every `schemaHash`, so neither invalidates generated clients or connected bridges.

  Upgrade `@hypequery/protocol`, `@hypequery/mcp` and `@hypequery/cli` together with the producer you pair them with; a producer that only sends field metadata on request is safe with older consumers either way.

## 0.25.0

### Minor Changes

- d8829e6: Portable semantic queries accept `having` and `timezone` (RFC 0025), so a host running through the semantic data plane can execute what the MCP `query_dataset` tool and client contracts already advertise.

  - `@hypequery/protocol`: `validateProtocolSemanticQuery` accepts `having` (dataset queries; each condition names a selected measure, with a numeric comparison) and `timezone` (RFC 0018's pinned registry) under extensions 1 and 2. New `ProtocolHavingCondition` and `ProtocolHavingComparisonOperator` types. Cache preimages refuse a non-empty `having` or a non-UTC `timezone` rather than leave them out of the key; `"UTC"` normalizes as if absent, so no existing preimage changes.
  - `@hypequery/deployment`: the semantic data plane counts `having` conditions against `maxFilters` together with filters and enforced constraints, refuses a `timezone` on a dataset with no visible time field, and refuses `having` on a hidden measure exactly as it refuses selecting one.
  - `@hypequery/datasets`: the portable executor passes `having` and `timezone` to the dataset client.

## 0.24.2

### Patch Changes

- 17ffe2b: Strict client-query rejections say where they failed. `validateProtocolClientQuery`
  now sets a JSON Pointer on every `HQ_CLIENT_QUERY` error (`/filters/0/value`,
  `/orderBy/1/field`, `/grain` for agents) instead of the root for most of them.
  Pointers name contract members and item indexes only; an unknown member is still
  reported at the root because its name is submitted data. The shared conformance
  fixtures pin the pointers for TypeScript and Python.

  The typed endpoint schemas from `buildClientContractQuerySchemas` carry the pointer
  as the zod issue path, and the MCP HTTP bridge names it in its error message
  (`Invalid client query at /filters/0/value.`).

## 0.24.1

### Patch Changes

- 21171cf: Name the field when a client contract has one this version doesn't know. `ProtocolClientContractError` gains an optional `field`: for `HQ_CLIENT_UNKNOWN_FIELD`, the first unknown member at `path` (whose value, the parent object, is unchanged). `hypequery generate:client` reports where it is (for example `/endpoints/0/annotations`) and suggests upgrading `@hypequery/cli`, since the contract usually comes from a newer hypequery.

## 0.24.0

### Minor Changes

- 24f82d5: Client contracts can carry an optional `annotations` member per endpoint: the
  dataset group's `label`/`description` and per-dimension/measure `fields` text
  (RFC 0018 amendment). Text follows the deployment contract's rules (non-blank,
  no control characters, at most 4096 UTF-8 bytes) and is excluded from
  `schemaHash`, so rewording a description never trips the execution-time schema
  pin; `contentHash` still covers it. The MCP HTTP bridge's `list_datasets` now
  shows each group's own description (and label) instead of the generic text, and
  `get_dataset_schema` returns the annotations with each endpoint profile.
  `generate:client` emits them as JSDoc on each `ClientApi` entry and output row
  field. Upgrade these packages before pointing them at a backend that emits
  annotations: earlier validators reject the new member.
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

## 0.23.0

### Minor Changes

- 5c6c96c: Publish `measure.merge` measures to the deployment contract (RFC 0022). A base
  measure may use `aggregation: 'merge'` with a `stateFunction` from the shared
  allowlist (now exported by `@hypequery/protocol`); it takes no filters or `sql`,
  and in contract 3 carries `approximate: true` exactly for estimating states.
  Deployments rehydrate merge measures, so hosted runtimes can serve
  pre-aggregated tables. A metric over a merge measure is still refused, because
  the expression grammar has no merge aggregate.

## 0.22.0

### Minor Changes

- ffc2610: Add `rowResolution` (RFC 0021), the one API for reading versioned ClickHouse
  sources, in code and in the deployment contract, so they can be published.
  `{ kind: 'final' }` reads the source with `FINAL`; naming the engine
  (`replacing` with `deletedColumn`, `collapsing`/`versioned-collapsing` with
  `signColumn`) also keeps only current rows, on base reads and relationship targets.
  Deployment contracts preserve the policy on validation, hashing and rehydration,
  so a published dataset reads exactly as it does locally.

  `final: true` is deprecated: it still works, is read as `rowResolution:
{ kind: 'final' }`, and logs a one-time warning. Its result-cache keys change once,
  because they are now built from `rowResolution`.

## 0.21.0

### Minor Changes

- 9d97163: Add semantic client contract v1 validation, canonical identities and strict HTTP/MCP query validation. Compile typed endpoint/tool schemas from public descriptors and test Python/TypeScript with the required shared conformance family. Existing catalog schemas keep their defaults.
- e0f9c6e: Add field visibility and enforced constraints (RFC 0019). `@hypequery/protocol` exports `validateProtocolFieldVisibility` and `resolveProtocolVisibleDatasetFields`. The semantic data plane accepts `resolveFieldVisibility` and `resolveConstraints`: hidden datasets and fields are refused exactly like unknown ones (before access and tenant checks), joins over hidden keys are hidden, and provider-enforced comparisons are ANDed onto every call within the dataset's filter ceiling. `DeploymentSemanticContextInput` names the input every context resolver receives. `projectAuthorizedDeploymentContract` takes a `visibility` option so discovery advertises only what execution accepts.

### Patch Changes

- cbf8691: MCP tools refuse a `limit` above the endpoint's `maxLimit` with `MCP_INVALID_ARGUMENTS` instead of silently clamping it, so an agent never mistakes a shortened page for the whole answer. Tool schemas built from a client contract advertise that ceiling as the `limit` maximum, and `validateProtocolClientQuery(..., 'mcp')` enforces it. HTTP requests keep clamping, as both Serve implementations do.
- e32fa97: Upgrade `@noble/hashes` to v2. Hash outputs are unchanged.

## 0.20.0

### Minor Changes

- d1e4194: Add `checkProtocolDeploymentContract`, `checkProtocolDeploymentContractV3` and `checkProtocolDatasetContract`, which report every failure in a contract in one pass (bounded at 100) instead of throwing the first. They accept exactly what the matching `validate*` functions accept and skip checks that depend on a part that already failed, so a mistake is not reported twice.

  A malformed SQL expression embedded in a deployment contract still fails with its `HQ_QUERY_IMPLEMENTATION_*` code, but its `path` now locates it in the contract (for example `$.datasets[0].dimensions[1].source.sql`) instead of the expression root (`$.sql`).

## 0.19.0

### Minor Changes

- 489a658: Support composite equality keys in dataset relationships using a non-empty keys array while preserving existing from/to definitions. Compile all pairs as a single-match AND join through the key-pair form of `leftAnyJoin` (`@hypequery/clickhouse` >= 2.13.0), preserve tenant scoping and related-measure inputs, and check uniqueness of full non-NULL target tuples. Retain all key pairs in catalogs and portable contract round-trips. Declare `@hypequery/clickhouse` >= 2.13.0 as an optional peer dependency of datasets. Existing `{ from, to }` relationships are unchanged and are not subject to the composite identifier rules. Portable contracts only carry `keys` for two or more pairs, and `keys[0]` must match `from`/`to`.

## 0.18.0

### Minor Changes

- a8e502e: Accept RFC 0011 (query event 1 and query diagnostics 1), and align the reference validators with the accepted text.

  `@hypequery/protocol`:

  - `validateProtocolQueryEvent` and `validateProtocolQueryDiagnostics` check `kind` and `version` before the field set. A newer record that adds fields now reports `INVALID_VERSION`, not `UNKNOWN_FIELD`, so a consumer can skip it.
  - `occurredAt` must be a real calendar instant with zero or three fractional digits. `2026-02-30`, `24:00`, and `.5` are rejected.
  - Free-text fields reject unpaired surrogates. `debugQuery` may contain tab, line feed, and carriage return, because the compiler's debug form spans lines.

  `@hypequery/protocol-conformance`:

  - `query-events-v1` and `query-diagnostics-v1` gain cases for validation order, versions with added fields, calendar and precision limits, exact byte boundaries, attempts, runtime identity format, and unpaired surrogates.

## 0.17.0

### Minor Changes

- cc877bc: Accept RFC 0009 (capability contract 1 and cache preimage 1), and add the cache preimage and tenant fingerprint to the reference implementation.

  `@hypequery/protocol`:

  - `buildProtocolCachePreimage` builds the canonical bytes that identify a cached semantic result, to be passed to `deriveProtocolCacheKey`. They cover:
    - the normalized RFC 0003 query;
    - the definition identity;
    - the tenant scope, as fingerprints;
    - the effective row limit.
  - `deriveProtocolTenantFingerprint` computes the keyed fingerprint that RFC 0011's `tenantFingerprint` refers to.
  - Failures throw `ProtocolCachePreimageError` with a stable `HQ_CACHE_PREIMAGE_*` code.

  `@hypequery/protocol-conformance`:

  - The bundled fixtures gain the `cache-preimages-v1` family, and the reference adapter announces it.

## 0.16.0

### Minor Changes

- 74f4843: Deployment contract 3 accepts `window` measures (`trailing`, `toDate`, or `cumulative`) and `shift` measures over a base measure of the same dataset (RFC 0015). They require a dataset `timeField` and inherit `approximate`, and derived measures may use them. `cumulative` is limited to `sum`, `count`, `min` and `max`.
- 5d798f4: Add deployment contract 3 (RFC 0015) through `validateProtocolDeploymentContractV3` and `prepareProtocolDeploymentContractV3`, with identity domain `hypequery:deployment:v3\0`. Contract 3:

  - renames the dataset filter allow-list to `allowedFilters`;
  - adds dataset `segments`, whose predicates compare the dataset's own dimensions with literals;
  - accepts `approxCountDistinct` measures with a required `approximate` marker, which derived measures inherit;
  - allows `minute`/`hour` default grains.

  A contract 3 envelope that uses none of these is rejected, because it must be published as contract 2 (the lowest-version rule). Contract 2 validation and identities are unchanged. The conformance corpus gains the `deployments-v3` family.

- 1ddd78b: Add expression extension 2 (RFC 0015) validation. Pass `{ extension: 2 }` to `validateProtocolExpression` or `validateProtocolSemanticQuery` to accept `minute`/`hour` grains, the `approxCountDistinct` aggregation, query `segments`, and one-hop relationship-qualified `measures`. Extension 1 remains the default and is unchanged. The conformance corpus gains the `expressions-v2` family, which the reference adapter announces.
- 2ddef5b: Add semantic invocation 2 (RFC 0015) through `validateProtocolSemanticInvocationV2`. It is identical to version 1, except that the operation is validated under expression extension 2. Under the lowest-version rule, a version 2 request that uses no segment, sub-day grain, or relationship measure is rejected. `validateProtocolSemanticInvocation` remains version 1 only. The conformance corpus gains the `semantic-invocations-v2` family.

## 0.15.0

### Minor Changes

- 827d32c: Accept RFC 0007 and RFC 0008, freezing deployment bundle manifest version 1
  and deployment release version 1.

  Both accepted texts record rules the implementations already enforce and the
  Proposed texts left implicit. For bundles: the `node`/`python` runtime set, a
  manifest with no artifacts being valid for a dataset-only deployment, digests
  being lowercase hexadecimal rather than case-folded, and the optional `source`
  block — its root, entrypoint, sorted and case-unique files, and git revision
  with a 40- or 64-character commit and a valid reference name for a branch.
  Path uniqueness is stated as applying under ASCII case folding across the
  deployment file, artifacts, and source files together, and a path whose
  ancestor directory is itself a declared file is rejected because the two
  cannot coexist on a real filesystem.

  For releases: `bundleIdentity` is lowercase hexadecimal, matching the bundle
  identity it names.

  Every rule was checked against both implementations before being recorded, in
  an 83-probe differential run covering the envelope, path grammar, ordering and
  uniqueness, the source block, git reference rules, target tokens, and both
  identity hashes. Neither implementation changed.

- 8dcaf88: Accept RFC 0010 and freeze compiled query 1.

  The contract fixes the closed operation set, named typed parameters carrying
  their own declarations, a closed settings allow-list applied only by trusted
  components, deadline precedence in which a caller may shorten but never extend
  the window and caller cancellation outranks expiry, a redacted debug form that
  is deliberately invalid as database SQL, and a closed public error category
  set.

  Accepted on one implementation plus a recorded obligation on the other, rather
  than on an agreement between two, and the RFC says so. The Python planner
  implements the plannable surface. `@hypequery/clickhouse` does not yet satisfy
  the parameter rule: it accepts `{name:Type}` placeholders but rewrites them
  client-side into positional markers and substitutes escaped literals into the
  statement, so a value reaches the database inside SQL text. Acceptance turns
  that into a defect against a frozen contract — the package must bind through
  ClickHouse's native server-parameter mechanism, with its public placeholder API
  unchanged. Tracked as TSP-04.

- 9c5275b: Accept RFC 0006 and freeze deployment contract version 2.

  The accepted text states the rules both implementations already enforce but
  the Proposed text left implicit: relationship `queryable` must agree with the
  relationship kind, targets must resolve within the contract, sensitivity comes
  from a closed set, a currency is three uppercase ASCII letters, an endpoint
  path is absolute, and tenant `auto-inject` declares its column.

  It adds three sections. Absent, empty, and null: an optional field is absent or
  valid, never `null` — stated because the distinction is invisible in languages
  without `undefined`. Derived measures: aliases map to base measures in the same
  dataset and the formula references exactly those aliases, over a closed
  arithmetic grammar, with names unique across base and derived together.
  Embedded SQL expressions: a malformed RFC 0005 envelope keeps its own
  `HQ_QUERY_IMPLEMENTATION_*` codes rather than being flattened into a deployment
  code.

  The shared `deployments-v2` corpus gains a rejection file — 26 cases covering
  each of those rules. The family previously had one success and one identity
  case, which cannot distinguish a faithful validator from one that accepts
  contracts another implementation rejects.

- 384b808: Accept RFC 0004 and freeze portable query schema extension version 1.

  The accepted text pins the constraint rules both implementations already
  enforce: an `object` declaring all three of `properties`, `required`, and
  `unknownProperties`; non-empty `enum.values`; at least two `union.variants`;
  and the numeric bound rules covering inclusive-with-exclusive, reversed, and
  unsatisfiable ranges.

  It also specifies defaults. `default`, `literal.value`, and `enum.values` are
  canonical values, so composites are tagged and a raw JSON array or object is
  not a default. A declared `default` must be a value its own schema accepts,
  checked when the schema is validated rather than when a request arrives, so a
  contract no caller could satisfy fails at build time. `void` declares no
  `default` field at all, making a supplied one an unknown field rather than an
  invalid value.

  The shared `query-schemas-v1` corpus grows from 13 to 24 rejection cases,
  pinning each of those rules across languages.

- 39ef77a: Accept RFC 0005 and freeze query implementation extension 1.

  The accepted text records rules both implementations already enforce and the
  Proposed text left implicit. Field sets are exact and every field is required,
  with an unknown field reported before any value on a known one. A non-string
  `kind` is a type error and an unrecognised string is an unknown kind, on the
  implementation, on a parameter source, and on a tenant policy alike;
  `sql-expression` is not a member of the implementation union, because the two
  surfaces share an error domain and a limit set but are separate validators.

  Trusted text is non-blank, where "blank" is the set `String.prototype.trim`
  removes — which includes U+FEFF, so a byte-order mark alone is blank rather
  than content. Parameter names, physical sources, and expression dependencies
  reject duplicates. A `not-required` tenant policy alongside a tenant-sourced
  parameter is a contradiction and is refused, and a `required` policy must name
  the one tenant-sourced parameter, of which there must be exactly one. An
  embedded semantic query or output schema keeps its own validation but reports
  in this surface's error domain, so a caller handles one error type.
  Entrypoints and dependencies are RFC 0002 qualified identifiers.

  Every rule was checked against both implementations before being recorded, in
  a 24-case run in which all 24 agreed. Neither implementation changed.

  The shared `query-implementations-v1` corpus grows from 9 rejections and 7
  successes to 32 and 10, pinning each recorded rule.

### Patch Changes

- 83d601f: Reject an unpaired high surrogate at the end of a string during canonical value validation. Previously `validateCanonicalValue("\ud800")` was accepted, and such a string encodes to the same UTF-8 bytes as `"�"`.

## 0.14.0

### Minor Changes

- 3eeebb2: Make the v2 deployment contract the sole supported deployment format, with dataset-owned derived measures, canonical encoding, and domain-separated identity. Reject hidden properties on deployment and local dataset contract arrays.

### Patch Changes

- 623136a: Build and rehydrate deployment contracts, including derived measures. Local dataset adapters and metrics remain available. Use one shared SQL-expression validator for dataset fields and query implementations.

## 0.13.0

### Minor Changes

- f639bd4: Carry a derived metric's authored formula in the deployment contract, so derived
  metrics execute portably instead of failing closed.

  A derived metric's contract expression already stated what the metric means: it
  inlines each input's aggregate where the formula named it. What it dropped were
  the aliases. Those are not cosmetic — they become the column names of the
  intermediate aggregate and are referenced by the outer select, so a catalog
  rebuilt without them computes the same number through different SQL. Decision
  0005 excludes a surface that cannot be made byte-identical, which is why
  `CORE-12` refused derived metrics rather than approximating them.

  `ProtocolDatasetMetric` gains an optional `derivation` carrying the inputs under
  their aliases and the formula written in terms of them. It is additive: a
  contract produced before this field stays valid, and simply remains
  non-portable. Validation proves the two forms describe one formula —
  substituting the inputs back into the authored form must reproduce the inlined
  one exactly — so they cannot disagree silently. Inputs are ordered, not sorted,
  because each becomes a column of the intermediate result in that order.

  A derivation is also held to the grammar a formula can be rebuilt from, which is
  narrower than RFC 0003: arithmetic over references and the five formula
  functions, with a literal only as a `round` precision or a `coalesce` fallback.
  Accepting a comparison, or a one-argument `round`, would publish a contract that
  validates and then fails at the point of use. Eligibility follows the metric's
  expression rather than its `kind`, because `kind` reports `grained-metric` for
  both a base metric pinned to a grain and a derived one.

  `rehydrateProtocolDatasets` rebuilds the formula by calling the same helpers in
  `formulas.ts` that authored it, rather than compiling the expression to SQL a
  second time. Those helpers carry the `toSQL` closures that decide spacing,
  parenthesisation, and function spelling, so byte-identity is structural rather
  than reimplemented and cannot drift.

  The `CORE-16` equality harness now covers derived metrics across every axis it
  already generated — grouping, all five grains, filters, ordering, pagination,
  joins, and tenant predicates — over every formula helper, including a derived
  metric pinned to a grain, whose `kind` reports `grained-metric` rather than
  `derived-metric`. A metric whose contract omits the formula still fails closed
  with `unsupported-capability`, in both rehydration and the portable executor.

- 0ba2fa6: Require dataset and endpoint tenancy to agree in both directions in a deployment
  contract. The contract already refused to publish a tenant-scoped dataset
  through an endpoint that does not require a tenant; it now also refuses the
  reverse, where an endpoint requires a tenant over a dataset that declares no
  field to scope by.

  That shape resolves a tenant and then has no column to filter on, so the query
  reads every tenant's rows while the endpoint reports tenancy as enforced. Named
  queries with a compiled-SQL implementation have always been validated in both
  directions; datasets and metrics now match.

  A contract of that shape is rejected with `HQ_DEPLOYMENT_INVALID_REFERENCE` at
  `$.datasets[i].endpoint.tenant` or `$.datasets[i].metrics[j].endpoint.tenant`.

## 0.12.0

### Minor Changes

- abd39a9: Accept RFC 0003 and freeze portable dataset expression extension version 1.

  The accepted text specifies expression depth and node accounting, independent
  collection limits, predicate-only aggregate and query filters, exact query
  identifier shapes, safe-integer pagination, deterministic validation order,
  and immutable detached validation results.

  The shared `expressions-v1` corpus now pins both sides of every protocol limit:
  depth 16/17, 1,000/1,001 expression nodes, and 100/101 collection items. It
  also covers both valid `round` arities, empty aggregate filters, the safe
  integer maximum, invalid aggregate option combinations, non-predicate filters,
  metric-query field exclusion, and invalid pagination and ordering values.

  The conformance reference adapter now materializes deterministic generators for
  success cases as well as rejection cases, allowing large exact-boundary inputs
  to remain compact in the portable corpus.

- 969bea6: Add bounded agent-oriented descriptions, examples, synonyms, formats, units, currency, timezone, freshness, ownership, sensitivity, and query defaults across dataset catalogs and deployment contracts.
- 7a1a5c6: Add portable semantic invocation records (RFC 0014): the dataset/metric
  invocation request, its result, and a closed failure record, with validators,
  limits, and stable `HQ_INVOCATION_*` codes.

  Identifiers are normalized into `operation` rather than duplicated beside it, so
  a request cannot name two different datasets. There is no tenant field: a caller
  cannot supply or change a tenant. The failure record has no field that accepts
  SQL, parameter values, tenant identifiers, physical source details, or a
  provider exception, and adds the `unsupported-capability` category decision 0005
  requires.

  These are types and validation only — no data-plane or runtime execution.

## 0.11.1

### Patch Changes

- 5d45045: Add a default export condition so CommonJS-targeting transforms can resolve the package entry point.

## 0.11.0

### Minor Changes

- 920878a: Add cache key derivation (RFC 0013, TSP-02).

  `@hypequery/protocol` gains `deriveProtocolCacheKey`,
  `deriveProtocolCacheNamespaceToken`, `ProtocolCacheKeyError`, and
  `PROTOCOL_CACHE_KEY_LIMITS`. Nothing else changes; no existing behaviour is
  affected.

  The derivation turns a canonical query preimage into an opaque store key with
  `HMAC-SHA-256` under a per-project, per-environment secret. It addresses
  PYSEC-008: the current semantic cache uses readable canonical JSON as the store
  key, so the physical source table, every filter operator and value, and the
  resolved tenant predicate and value all appear in `SCAN` output, eviction and
  expiry logs, cache-hit metric labels, and admin consoles.

  An unkeyed digest would not fix that. The preimage structure is public and the
  value space for a tenant identifier or an email is small enough to enumerate
  offline, so confidentiality requires a secret rather than a hash.

  The scheme separates namespaces two ways: an opaque namespace token forms a
  stable prefix for stores that support prefix operations, and the namespace also
  participates in the entry MAC directly, so two namespaces cannot collide even
  in a store that ignores prefixes. Rotation increments a key version and is a
  cache flush by design — entries under a retired secret become unreachable
  rather than being served.

  `@hypequery/protocol-conformance` gains the `cache-keys-v1` family, and a fix
  that reaches further: `compareSuccessOutput` only compared adapter output for
  `tagged-values-v1` and `identifiers-v1`. Every other family's success cases
  passed on `ok: true` alone, whatever they returned. Cache-key output is now
  compared, and a regression test asserts that a mismatched key, a mismatched
  namespace token, and empty output each fail.

  RFC 0013 is accepted, freezing cache key version 1 before PYC-04 implements it
  in Python. Cache namespaces use the RFC 0008 deployment-target grammar, so
  existing targets such as `project-1` do not need a second identifier mapping.
  The error precedence is also frozen as secret, namespace, version, then
  preimage, with overlap fixtures pinning the first failure.

- 643abff: Accept RFC 0001 (tagged ClickHouse value model) and align the reference
  implementation and conformance adapter with it.

  Both behaviour changes are relaxations for every real timezone identifier —
  input that was previously rejected is now accepted — so existing callers
  producing valid values are unaffected.

  **Canonical strings now permit tab (U+0009), line feed (U+000A), and carriage
  return (U+000D).** Every other C0 control, DEL, and the whole C1 range remain
  forbidden. The previous blanket C0 ban made multi-line descriptions impossible.

  **Timezone validation now accepts single-component identifiers.** The old
  pattern required a `/`, so `EST`, `GMT`, `CET`, `MST7MDT`, and `W-SU` — all
  real tzdb entries — were rejected while only `UTC` passed via a special case.
  One edge tightens: the first component must now begin with an ASCII letter,
  so a multi-component identifier with a leading underscore such as `_Foo/Bar`
  — previously accepted, never a real tzdb entry — is now rejected.
  Validation remains lexical and never consults the host timezone database:
  Python `zoneinfo` and JavaScript ICU disagree about renamed zones such as
  `Europe/Kiev` versus `Europe/Kyiv`, and conformance must not depend on the OS
  image. Identifier existence is a deployment-time check against the target
  server's `system.time_zones`. The first component must begin with a letter, so
  offset-shaped input such as `+0200` is still rejected.

  The RFC additionally pins behaviour that was previously underspecified without
  changing this implementation:

  - Metadata integers (`version`, `bits`, `precision`, `scale`, `code`) are
    defined **by value, not lexical form**. `1`, `1.0`, and `1e0` are all
    accepted and all canonicalize to `1`. A lexical rule was considered and
    rejected: JavaScript erases the distinction at parse time, so it could only
    be honoured by one language on the programmatic entry path, creating a
    cross-language divergence without preventing any confusion or hash
    collision.
  - Exact `DateTime`/`DateTime64` bounds, named the **portable v1 range** — a
    deliberately conservative subset rather than a restatement of ClickHouse's
    own limits, which differ by precision and have moved between releases.
    `DateTime64(9)` caps at `2262-04-11T23:47:16.854775807Z`, the largest
    signed-64-bit nanosecond tick count since the epoch.
  - RFC 8785 number serialization is the ECMAScript `Number::toString`
    algorithm. JavaScript inherits this from `JSON.stringify`; other languages
    must implement it explicitly and must not delegate to a host `repr` or
    default JSON encoder.
  - Map-entry depth and node counting, and which size limit binds on the
    already-parsed entry path.

  `HQ_VALUE_UNSAFE_OBJECT` was in the RFC but missing from the conformance
  manifest and from the stable-code list asserted by `fixtures.test.ts`, making
  it the one frozen failure code no implementation had to demonstrate. It now has
  a shared `unsafe-accessor` rejection case — the same generator the expression,
  schema, event, deployment, bundle, and release families already use — plus a
  requirement that each implementation declare a language-specific
  hostile-object suite.

  Fixtures grew from 18 success and 28 rejection cases to 32 and 35. The
  additions concentrate on float canonicalization boundaries, where the corpus
  previously held a single case (`1.5`) that agrees across languages by
  coincidence, and pin the failure code at every timezone edge: leading
  underscore, offset-shaped input, and the 64-byte cap (`HQ_VALUE_TOO_LARGE`,
  like every other byte-limit failure).

  The RFC 0012 language-specific hostile-object suite declaration now has a
  home in the wire protocol: an optional `hostileObjectSuite` field (`count`
  plus `mechanisms`) on the adapter `hello` message, copied by the runner into
  the run summary and rendered in reports. The reference adapter declares the
  seven mechanisms its suite covers. The runner validates the declaration and
  requires it whenever an announced fixture family contains a host-model
  conditional case, so missing or malformed evidence cannot produce a passing
  report.

  **RFC 0002 (portable identifiers) is also accepted**, with no implementation
  change. The validation order — type, empty, length, grammar, reserved — was
  already implemented but unspecified, and it is load-bearing: the grammar check
  running before the reserved-prefix check is what keeps the case-insensitive
  comparison behind an ASCII gate, where host case-folding rules agree. The
  order is now normative, the per-segment scope of the reserved namespace is
  stated, and the identifier corpus gained boundary cases at every limit
  (segment 128 bytes, 8 segments, qualified 512 and 513 bytes) plus cases
  pinning each precedence overlap. It grew from 4 success and 8 rejection cases
  to 7 and 13.

  **RFC 0012 (cross-language conformance) is also accepted.** The per-case
  timeout is pinned at 5000 ms by default, and the RFC now states that a green
  run is evidence only for the families an adapter announced — cases in
  unannounced families are reported as not run, so an adapter that announces one
  family exits zero while leaving most of the corpus untouched.

## 0.10.2

### Patch Changes

- e370da0: Refresh every npm package page with a concise README and complete HypeQuery homepage and repository metadata.

## 0.10.1

### Patch Changes

- 6a95ba5: Capture the checked-out Git branch alongside commit and dirty state in deployment source snapshots. Cloud login no longer reads or sends Git branch context; project and environment remain the only deployment-target inputs.

## 0.10.0

### Minor Changes

- 24e0bd5: Capture, verify, upload, and receive multi-file project source snapshots with deployment bundles, including the API entrypoint and optional Git revision provenance.

## 0.9.0

### Minor Changes

- 04abd3c: Add metadata-only query event and privileged query diagnostics validators with closed field sets, size caps, redaction and retention classes, and safe version evolution, per RFC 0011.

## 0.8.0

### Minor Changes

- 7097da6: Add generation-pinned deployment host assembly, bounded Fetch and Node data-plane adapters, duplicate-aware JSON schema parsing, activation-triggered reconciliation, and a reference filesystem host lifecycle.

## 0.7.0

### Minor Changes

- 9a8ac57: Add a reusable protocol schema-value parser and provider-neutral deployment data-plane execution with bounded schema application, access and tenant policy enforcement, portable implementation adapters, typed SQL bindings, and activation-pinned supervised runtime dispatch. Reject ambiguous duplicate named-query routes in deployment contracts.

## 0.6.0

### Minor Changes

- 268818b: Add target-scoped deployment activation with immutable history, atomic
  compare-and-swap semantics, rollback support, and a filesystem reference
  registry.

## 0.5.0

### Minor Changes

- 3a8cad6: Add deterministic target-bound deployment release envelopes and a CLI command
  that prepares them only from fully verified deployment bundles.

## 0.4.0

### Minor Changes

- b92a0a1: Add versioned deployment bundle manifests, canonical identities, deterministic
  bundle directory builds, and strict filesystem verification for deployment and
  runtime artifact bytes.

## 0.3.0

### Minor Changes

- 05d2a4d: Add canonical deployment contract encoding and domain-separated identities, expose deployment generation on Serve APIs, and add CLI build and validation commands for deployment artifacts.

## 0.2.1

### Patch Changes

- 90c02f7: Reject grained deployment metrics whose fixed grain is not included in their supported grains, and require a dataset time field for every grained metric.

## 0.2.0

### Minor Changes

- 28e998f: Add the portable Dataset deployment contract, strict protocol validation, and
  Dataset/Serve adapters for producing deployment artifacts from existing
  definitions.

## 0.1.0

### Minor Changes

- 83847f5: Add the public protocol package scaffold and document ownership, versioning,
  compatibility, and export boundaries for portable Hypequery artifacts.
