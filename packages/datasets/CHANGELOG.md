# @hypequery/datasets

## 0.39.0

### Minor Changes

- 9bc31ed: Report what dataset queries cost the database. `createDatasetClient({ queryCost: true })` adds `meta.cost` with the dataset, tenant, rows and bytes read, server time and query ids; pass a function to receive every cost. In serve, the new `onQueryCost` hook reports it for each dataset endpoint query. Cached results say `cached: true` instead of repeating the original cost. Off by default. Serve never sends the cost to callers, unless the endpoint sets `trustedDiagnostics`. The counters need `@hypequery/clickhouse` 2.18.0.
  
  Consumer-breaking: no
- 90c1e86: Prepare datasets for `@hypequery/clickhouse` 3.0, which removes `rawQuery()`, `rawStream()`, `rawArrowStream()` and `toSQLWithParams()`. A query builder factory can now offer `datasetStatements` to run the SQL the datasets planner writes, and `createQueryBuilder()` does. Datasets still uses the `raw*` methods while the factory has them, so nothing changes on 2.x.
  
  Consumer-breaking: no

### Patch Changes

- c1ea933: Add `identifierPolicy` to `createQueryBuilder()`: `warn` reports, and `enforce` rejects, any table, column or alias name passed to a builder method that is not a valid identifier. It is off by default in 2.x, and 3.0 will reject such names. SQL expressions in dataset definitions are not affected.
  
  Add `toRedactedSQL()` and `redactStatement()`, which show a query with each bound value replaced by its type, for logs.
  
  Consumer-breaking: no

## 0.38.0

### Minor Changes

- 8c73c55: Query calculations and nested/total measures are no longer ClickHouse-only. An engine opts in through two new optional dataset SQL rules (`@hypequery/datasets/internal`): `calculationStage` enables `limitBy`, the `other` bucket, joined share and total denominators and nested calculations, and `multiStageMeasures` enables nested and total measures (RFC 0034). Statements the calculation stage composes are now re-bound in the outer statement on engines with numbered placeholders, and the `other` bucket and NULL-safe joins are spelled through the dialect. Statements under a calculation stage select `period` as the engine's bucket (the internal option `periodAsBucket`) and the outer stage renders it, so a DST fall-back's repeated hour stays two keys through share, total and rank joins. Engines can use `calculationStage.otherValue` to display native enum values alongside a text label. ClickHouse SQL is unchanged.
  
  Consumer-breaking: no
- 9b54876: Plan time measures through engine-neutral SQL rules, so a datasets engine other than ClickHouse can run trailing, toDate, cumulative and shift measures. Time filters can compare the converted bound instead of the converted column, which keeps Postgres indexes usable. Planner identifiers are quoted through the dialect. ClickHouse SQL is unchanged. Where an engine renders `period` from its bucket (Postgres, as a wall-clock time), results sort by the bucket, so a DST fall-back's repeated hour keeps chronological order and pages.
  
  Consumer-breaking: `DatasetSqlDialectRules` (from `@hypequery/datasets/internal`) replaces `rowElement` with `isolateColumns` / `isolatedColumn` / `isolatedColumnProbe`, makes `asofLeftJoin` a method, adds a `kept` argument to `selectAllExcept` and a canonical `timezone` argument to `timezoneOf`, and adds the required members `periodValue`, `booleanLiteral`, `derivedTable`, `selectWithAliasReferences` and `columnReference`. `QueryBuilderLike` gains the optional `whereConverted`, the rules the optional `queryTimeValue` and `queryTimeValueWithOffset`, and `DatasetQueryExecutionOptions` the optional internal `periodAsBucket` (additive). Migration: dialects built with `defineDatasetSqlDialectRules` must implement the new members, and spread `clickhouseDatasetSqlDialect` for anything they do not override. Hooks passed as a public `DatasetSqlDialect` are completed from the ClickHouse rules and need no change.
- 9faa859: Refuse datasets an engine cannot run when an API is set up, not on the first query that reaches them. `datasetQueryBuilderErrors(dataset, queryBuilder)` lists the problems, and `assertDatasetsSupported(datasets, queryBuilder)` throws on any. The checks cover:
  
  - raw `sql` that is unsafe under the engine's lexer
  - a ClickHouse SQL source (RFC 0028) on another engine
  - row resolution (`final: true`) without a row-version modifier, including on relationship targets
  - aggregations the builder does not implement, such as `merge` or `percentile`
  - nested and total measures on an engine other than ClickHouse
  - relationships without a single-match join
  
  `createAPI` runs the check over its datasets.
  
  `DatasetSqlDialectRules` gains the optional `booleanExtremes`: an engine that sets it to `false` has measures taking the min or max of a boolean dimension refused up front.
  
  Consumer-breaking: no

### Patch Changes

- 09848da: Engines can now refuse a raw `sql` expression whose literal boundaries they can't place unambiguously, with an error naming the field and the forms to avoid. Postgres uses this for `$` outside quoted literals and for version-dependent `E'…'` strings. ClickHouse behaviour is unchanged.
  
  Consumer-breaking: `DatasetRawSqlExpressionError` (from `@hypequery/datasets/internal`) gains the member `'ambiguous-literal'`. Migration: code that switches over the error kinds must handle it, for example by treating it like `'unterminated-literal'`.
- 421e2c4: Result cache keys now separate engines. A query on a non-ClickHouse engine, such as Postgres, folds that engine into its key, so clients on different engines that share a cache store and secret never serve each other's results. ClickHouse keys are unchanged.
- 5599c03: Cap the optional `@hypequery/clickhouse` peer at `<3.0.0`, so installs of this datasets release never resolve a future clickhouse 3.0 whose execution contract may differ.
- 12b73c5: The derived-metric GROUP BY check accepts the expression behind an intended alias, so engines that group by the aliased expression (Postgres) pass it.
- e5ee279: Fix hourly window, cumulative and shift measures on ClickHouse 26.12 across a fractional UTC offset change, such as the 30-minute DST jump in `Australia/Lord_Howe`. ClickHouse 26.12 (ClickHouse#131620) starts the hours after such a change on the wall clock (`03:00`, `04:00`), where earlier servers used a `:30` grid for the rest of that day. The time-measure compiler stepped hour buckets by adding 3600 seconds, so on 26.12 the output series stayed on `:30` and rows after the change missed their bucket. Hour buckets are now stepped with `toStartOfHour(addHours(...))`, so the series follows whichever hour grid the server uses. Results in whole-hour zones and on earlier servers are unchanged.
- 6fbcc16: Time filters inside an `or` group compare the bare time-key column in every alternative, not just the first, so an index on the time key applies to the whole condition on engines that bind converted values (Postgres). ClickHouse SQL is unchanged.
- b1181d5: A month, quarter or year shift at minute or hour grain keeps the real width of an hour bucket that a fractional time-zone offset change shortens (on ClickHouse 26.12's wall-clock hour grid, for example `Australia/Lord_Howe`). It no longer compares a full prior hour and counts events from the extra half hour.
- 48014cf: Time-measure queries (trailing, toDate, cumulative, shift and formulas over them) no longer scan a dataset's whole history. The source scan is bounded to the requested range, widened by every lookback the query needs and a timezone margin, with no lower bound for cumulative measures. Exact filtering is unchanged, so results are identical. On Postgres the bound uses a time-key index.
- 2690c85: Query time zones keep the caller's IANA spelling instead of ICU's legacy link, so `Asia/Kathmandu` is no longer sent to the database as `Asia/Katmandu`, a name some Postgres builds reject.
- 164dcf0: Link to the hypequery homepage from each package README.
- Updated dependencies [164dcf0]
  - @hypequery/protocol@0.32.1

## 0.37.0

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

### Patch Changes

- Updated dependencies [34c6c94]
- Updated dependencies [29208f8]
- Updated dependencies [817509a]
  - @hypequery/protocol@0.32.0

## 0.36.0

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

- 0dfbeb1: A base measure's fixed filter can read a to-one relationship's field, for example `measure.count('id', { filters: [eq('response.isTest', false)] })` on a `comments` dataset with `belongsTo response`, or `measure.avg('score', { filters: [eq('project.scoreType', 'nps')] })`. Before, join planning looked only at the query's dimensions, filters, ordering and enforced constraints, so the filter compiled to a bare `response.is_test` column and the query failed. Now selecting the measure, directly or through a derived, window or shift measure, a metric, or an omitted `measures` list, plans the same guarded single-match `LEFT ANY JOIN` (scoped by the target's row scope) that a query-level `response.isTest` filter does. This applies on the query-builder path and in semantic backend plans. The filter must name one hop over a `belongsTo` or `hasOne` relationship and a column-backed dimension of its target. A query that selects a measure breaking these rules fails validation and names the measure. Contract publishing refuses the measure too, and so does `Dataset.metric()` over it. A tenant-less dataset that joins a tenant-scoped target this way needs runtime tenancy, as for any other join. A relationship measure (`<relationship>.<measure>`) whose own filter reads a further relationship is refused as a second hop. A declared filter alias is still resolved first, so a dotted alias such as `"customer.status"` that maps to a local dimension keeps working and is not read as a relationship path.

  The filter publishes as the qualified reference the contract grammar already accepts, so contracts are unchanged. A contract that doesn't use the feature keeps its bytes and hash, and a rehydrated catalog compiles the same SQL; the decision 0005 equality corpus now covers this. A semantic backend plan's derived-metric inputs now resolve their filter fields to columns, as base metric plans already did.

- Updated dependencies [ca72e94]
- Updated dependencies [027f75e]
  - @hypequery/protocol@0.31.0

## 0.35.0

### Minor Changes

- 7bad2d0: A measure's fixed `filters` accept `{ and }`, `{ or }` and `{ not }` groups of comparisons, like query filters. They publish as RFC 0003 `logical` expressions, compile to one conditional-aggregate condition, and `rehydrateProtocolDatasets` rebuilds them. A release whose measure filter is a `logical` and/or/not, such as one saved by Cloud's model editor, therefore no longer fails to rehydrate, which had broken MCP discovery and execution for it. The rebuilt measure compiles the same SQL as the authored one, and the decision 0005 equality corpus now covers and, or and not filters. `generateDatasetSource` writes the groups back as code. A comparison that isn't field/operator/value is still refused with `HQ_PORTABLE_MEASURE_FILTER_NOT_COMPARISON`. Semantic (non-builder) backends refuse groups, as they do for query filters.

  Consumer-breaking: `MeasureOptions['filters']`, `MeasureDefinition['filters']` and `AggregationSpec['filters']` widen from `MetricFilter[]` to `MeasureFilterNode[]` (`DatasetFilterNode<MetricFilter>`, newly exported). Code that reads a measure's filters as comparisons must handle groups, for example with a group check before reading `field`.

- f896806: MCP query parity: `query_dataset` now offers the analysis features the semantic query protocol already runs.

  - `@hypequery/mcp`: `query_dataset` and `query_metric` accept `and` / `or` / `not` filter groups beside flat filters (each comparison keeps its field's operators), `inDateRange` relative ranges on time fields (`last 30 days`, `this quarter`, ...), and `timeKey` on datasets with alternate time axes (RFC 0029). `query_dataset` also accepts `fill` and RFC 0026 `calculations` (`filter`, `shift`, `window`, `formula`, `compare`, `rank`, `share`), `limitBy` and `other`; `orderBy` and `having` may name calculation outputs, and results carry `meta.calculations`. The flat filter form is unchanged. A new `queryFeatures` option on `createMCPExecutor` and `createMCPDiscoveryExecutor` turns each feature off (all default on); a gateway whose data plane validates under expression extension 1 sets `calculations: false`. Host `maxFilters` ceilings count comparisons inside groups (and, on a calculated query, `having` and filter-calculation conditions), as the dataset client does. A query the dataset client refuses as invalid (for example `fill` without a time range) is now `MCP_INVALID_ARGUMENTS` with the client's reasons rather than a retryable `MCP_EXECUTION_FAILED`. Deeply nested arguments are refused before parsing. The HTTP bridge (`--client-contract-url`) is unchanged: client contract 1 cannot describe these fields, so it neither advertises nor forwards them, and refuses them as before.
  - `@hypequery/datasets`: `buildCanonicalSemanticQuerySchemas`, `buildDatasetInputSchema` and `buildMetricInputSchema` take opt-in `filterGroups`, `relativeDates`, `fill` and `calculations` options (off by default, so existing schemas and manifest hashes are unchanged). With `filterGroups`, comparisons sharing an operator set share one schema shape, and groups and formulas are described once through `$ref`s to root `definitions`. New `toProtocolDatasetQuery` turns a dataset client query into the RFC 0003 dataset query envelope a semantic data plane validates. `JsonSchema` gains `pattern`, `$ref` and `definitions`. The protocol schema builders refuse `filterGroups`, `relativeDates` and `calculations` by name, since RFC 0004 schemas cannot describe them.

  The datasets API change is additive: a new `toProtocolDatasetQuery` export, new optional `SemanticQuerySchemaOptions` inputs, and new optional `JsonSchema` members (`pattern`, `$ref`, `definitions`), which schemas built without the new options never set.

  Consumer-breaking: no

- 7bad2d0: `DATASET_EXECUTION_CAPABILITIES` no longer claims what hypequery Cloud accepts (RFC 0030). Each feature's `cloud` flag, which always meant Core's portable runtime, is now `portable`. `cloud` stays as a deprecated alias of it, and `cloudDeploymentVersion` stays deprecated at its last value until a major release. A deployment target advertises the versions it accepts, and `hypequery deploy` checks them. The catalog projection and contract rehydration read filters, segments and time keys through `@hypequery/protocol`'s version-neutral readers. Behaviour is unchanged.

  Consumer-breaking: code that builds its own `DatasetFeatureSupport` objects must add `portable`.

### Patch Changes

- Updated dependencies [7bad2d0]
  - @hypequery/protocol@0.30.0

## 0.34.0

### Minor Changes

- 45c9ca6: Query-scoped calculations (RFC 0026): `rank`, `share`, `limitBy` and `other` now execute instead of being refused.

  - `rank`: SQL `rank()` over the grouped rows, partitioned by `within`, computed before `having` so a rank keeps its global position.
  - `share`: exact percent of total at the `of` grain. Additive inputs (`sum`/`count`, and filters, shifts, windows and compare differences over them) use `sum() OVER (PARTITION BY ...)`. Non-additive inputs such as `countDistinct` or `avg` are re-aggregated from source rows at the coarser grain and joined back with NULL-safe keys. Non-additive inputs over shifts or windows are refused by name.
  - `limitBy`: ClickHouse `LIMIT n BY`, after `having` and before paging.
  - `other`: keeps the top-N values of one string dimension (ranked over the whole filtered query, NULL never a top value) and buckets the rest as a label. It does this in one statement that regroups source rows, so every measure in the remainder row is exact. Filters, segments and measures still read source values.
  - On a dialect other than ClickHouse, `limitBy`, `other` and a non-additive `share` are refused by name; the portable executor reports them as `unsupported-capability` (reason `HQ_PORTABLE_QUERY_CALCULATION_DIALECT`). Share divisions go through the dialect's `formulaBinary('divide')`.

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
- b1cd3ce: SQL-sourced datasets (RFC 0028, proposed). A dataset's `source` can now be one read-only ClickHouse `SELECT`, written as `{ sql, dependencies, columns }`. This lets you model derived tables such as a `UNION ALL` activity stream. The SQL is checked when the dataset is defined: one statement, no settings, table functions, comments or parameters, and dependencies that match the tables it reads. Queries read it as a derived table aliased as the dataset, so tenant scoping and filters apply as they do for a table, and a `FINAL` inside the SQL pins `optimize_move_to_prewhere_if_final = 0`.

  `@hypequery/protocol` accepts the source in dataset and deployment contracts (`{ kind: 'sql', dialect: 'clickhouse', … }`) and exports `analyzeProtocolSqlSource` and `validateProtocolSqlSource`. `ProtocolDatasetContract.source` widens to `string | ProtocolSqlSource`. Python doesn't support SQL sources yet and rejects them.

  `hypequery onboard check` checks a SQL-sourced dataset's dependencies, not its alias, for missing tables, and skips its relationships in join checks.

### Patch Changes

- Updated dependencies [4293abd]
- Updated dependencies [ed06db9]
- Updated dependencies [2a14baa]
- Updated dependencies [b7a8b87]
- Updated dependencies [d524117]
- Updated dependencies [b1cd3ce]
  - @hypequery/protocol@0.29.0

## 0.33.0

### Minor Changes

- 60eb711: Publish and run deployment contract 3 (RFC 0015): segments, window and shift measures, `approxCountDistinct`, and sub-day grains (K-01).

  - `@hypequery/datasets`: `publishToCloud` and `buildProtocolDeploymentContract` emit contract 3 when a dataset uses segments, a window or shift measure, `approxCountDistinct`, or a `minute`/`hour` default grain, and contract 2 otherwise, so existing deployments keep their identity. Their return type is now `ProtocolDeploymentContractAnyVersion`. `rehydrateProtocolDeploymentContract` and the portable runtime read both versions and rebuild each feature to the SQL the authored dataset compiles. Query `segments` now reach the planner, and `between` filters arriving from the data plane are decoded. Published datasets accept every grain from `minute` to `year`. Because no contract carries a `timeGrains` restriction, a dataset that sets one must list all seven grains to publish. `buildClientContract` refuses a contract 3 deployment by name. A segment predicate that is not an `and` of comparisons is refused with `HQ_PORTABLE_SEGMENT_PREDICATE_NOT_CONJUNCTION`. `DATASET_EXECUTION_CAPABILITIES` reports TS and Python publishing and Cloud execution for all five features, and `cloudDeploymentVersion` is now 3.
  - `@hypequery/protocol`: `validateProtocolDeploymentContractAnyVersion`, `prepareProtocolDeploymentContractAnyVersion` (each version keeps its own identity domain), `validateProtocolDeploymentContractAtLowestVersion` (lowers a contract 3 with no contract 3 feature to contract 2), and the `ProtocolDeploymentContractAnyVersion` / `ProtocolDeploymentDatasetAnyVersion` types. Field visibility reads `allowedFilters` and reports the `segments` whose predicate reads only visible dimensions.
  - `@hypequery/deployment`: the semantic data plane accepts contract 2 or 3 and semantic invocations 1 or 2, and validates `segments` against the dataset, refusing a hidden segment exactly as it refuses an unknown one. Bundle verification and intake accept contract 3 bundles. `projectAuthorizedDeploymentContract` narrows contract 3 and lowers the result to contract 2 when nothing contract 3 remains visible.
  - `@hypequery/cli`: `hypequery deploy` and deployment validation accept contract 3. `onboard check` refuses one by name.

### Patch Changes

- Updated dependencies [60eb711]
  - @hypequery/protocol@0.28.0

## 0.32.0

### Minor Changes

- 8a03109: Publish reviewed business context (summary, KPIs, glossary, conventions, caveats) to Cloud alongside the deployment contract.

  - `@hypequery/protocol`: new `BusinessContextV1` document with strict validation and a canonical identity, and deployment bundle manifest version 2, which adds a required `businessContext` file entry. Bundles without context remain version 1, so existing bundle identities are unchanged.
  - `@hypequery/datasets`: `defineBusinessContext` and `defineCloudPublication({ deployment, businessContext })`. Bare `publishToCloud(...)` exports keep working.
  - `@hypequery/deployment`: bundle verification and intake accept version 1 and version 2 bundles; verified bundles expose `businessContext`. New `deploymentBundleFiles` helper defines the shared file order for upload, intake and storage.
  - `@hypequery/cli`: `deployment:build` and `deploy` write business context into the bundle and upload it. A glossary-only change produces a new bundle and release identity.

  Deploying a version 2 bundle requires a Cloud control plane on this `@hypequery/deployment` release or later.

### Patch Changes

- f99c717: `get_dataset_schema` names the time dimension when the dataset's `timeKey` is a column that a dimension reads under another name (`timeKey: 'occurred_at'` with `occurredAt: dimension.timestamp({ column: 'occurred_at' })`); it was `null`. `list_datasets` counts dimensions, measures and metrics from the same projection `get_dataset_schema` returns, so derived measures are counted and the two tools agree.
- Updated dependencies [8a03109]
  - @hypequery/protocol@0.27.0

## 0.31.0

### Minor Changes

- 33dfaf4: Client contracts can carry field metadata: a field's annotations may now include `synonyms`, `examples`, `format`, `unit` and `currency` (RFC 0018 amendment, 5 November 2026), the same vocabulary the deployment contract already validates. The MCP HTTP bridge returns it with each endpoint profile from `get_dataset_schema`, so agents served from a Python backend or Cloud see the synonyms, example values and units that local mode already shows.

  Field metadata is negotiated so released consumers keep working. Validators before this release reject the new members, so producers emit them only to a discovery request whose `x-hypequery-client-features` header names `field-metadata`; the MCP bridge sends it. `@hypequery/protocol` adds `CLIENT_CONTRACT_FEATURES_HEADER`, `acceptsClientFieldMetadata`, `parseClientContractFeatures` and `withoutClientFieldMetadata` (the reduced view for consumers that did not ask), and the `ClientAnnotationText` type. `buildClientContract` gains `fieldMetadata` (off by default): a Cloud or host discovery route sets it from the request header. Both views share every `schemaHash`, so neither invalidates generated clients or connected bridges.

  Upgrade `@hypequery/protocol`, `@hypequery/mcp` and `@hypequery/cli` together with the producer you pair them with; a producer that only sends field metadata on request is safe with older consumers either way.

- 83606fe: Add `@hypequery/datasets/codegen`: `generateDatasetSource(contract)` turns a deployment contract into idiomatic `dataset()` code, a `datasets.ts` and the `cloud.ts` entrypoint `hypequery deploy` reads. `publishToCloud` over the generated code builds the same contract, with members, and their `examples`, `synonyms` and SQL `dependencies`, in name order (`canonicalMemberOrder`), the only order code produces. Anything `dataset()` code can't express exactly is refused with `ContractExportError` rather than approximated. This is how a model built in hypequery cloud is exported to a repository.

  `publishToCloud` gains two optional settings: `endpoints`, a published dataset's exact endpoint policy in place of the one `access` derives (for example a cache TTL, or no row cap), and `supporting`, datasets published without an endpoint beyond those reached through relationships.

### Patch Changes

- Updated dependencies [33dfaf4]
  - @hypequery/protocol@0.26.0

## 0.30.0

### Minor Changes

- 872713e: `buildClientContract` no longer advertises `having` predicates or a per-request `timezone` by default. They are off unless the host's route passes them through to the data plane: a route that builds its operation from a fixed list of fields drops them, so a generated client could send them and get unfiltered rows. Hosts that pass them through opt in with `capabilities: { having: true, timezone: true }`.

  Both flags are part of each endpoint's hashed schema, so upgrading moves the `schemaHash` of every endpoint with a time field or a numeric measure. Regenerate clients (`hypequery generate:client`) after upgrading; until then `generate:client --check` reports drift, and a host that validates requests against the new contract refuses an old client's `timezone` instead of ignoring it.

- b99de97: Type dimension values in dataset and metric result rows (`DatasetRow`, `DatasetRowFor`, `MetricRow`, `MetricRowFor`, and the results of `createDatasetClient(...).execute()`) as what queries actually return. Numeric dimensions are now `number | string | null`, because the built-in ClickHouse adapter returns `Int64`, `UInt64` and wider integers as JSON strings to keep their precision. Every dimension, and `period`, also includes `null`, because `Nullable` columns return SQL NULL. A new `DimensionResultValue<T>` type describes these values; `@hypequery/serve` re-exports it. `InferDimensionType` is unchanged and still describes a dimension's declared type.

  This is a breaking type change. Code that read a numeric dimension as `number`, or any dimension or `period` without handling `null`, now fails to compile. Convert with `Number(value)` or `BigInt(value)` as needed, and check for `null`.

- 3bb485c: Stream dataset and metric results. `createDatasetClient(...).stream(target, query, context)` returns `{ data, meta }`, where `data` is a `ReadableStream` of row batches with the same row types and wire values as `execute()`, so memory stays flat however many rows there are. `streamArrow(target, query, context)` returns the result as Arrow IPC stream bytes with native column types. Both apply the same validation and tenant scoping as `execute()`. Their row ceiling is `limits.maxResultSize`, or the new `limits.maxStreamRows` where a dataset declares one, so exports can be allowed more rows than pages and agents; `meta.resultLimit` reports when the ceiling bounded a query. Streams skip the result cache and report no pagination. They need `@hypequery/clickhouse` 2.15.0 or later; the query builder protocol gains optional `stream`, `streamArrow`, `rawStream` and `rawArrowStream` methods.
- ae3a5fd: Add `buildDatasetClientContract(endpoints, { mountPath })`. It builds an RFC 0018 client contract from dataset definitions and metrics. It mirrors Python's `export_client_contract`, so an equivalent definition exports the same contract in both languages.

### Patch Changes

- 8d02067: Client contracts built from a deployment keep `isNull` and `isNotNull` on boolean filters that allow them, as RFC 0023 specifies. They were previously dropped, so a boolean filter allowing only null checks disappeared from the contract.
- 4c7cc13: A relationship join to a resolved (`FINAL`) target whose deleted column is named `_hq_match` no longer drops every target row: the join's match marker now avoids the current-row column's name.
- d8829e6: Portable semantic queries accept `having` and `timezone` (RFC 0025), so a host running through the semantic data plane can execute what the MCP `query_dataset` tool and client contracts already advertise.

  - `@hypequery/protocol`: `validateProtocolSemanticQuery` accepts `having` (dataset queries; each condition names a selected measure, with a numeric comparison) and `timezone` (RFC 0018's pinned registry) under extensions 1 and 2. New `ProtocolHavingCondition` and `ProtocolHavingComparisonOperator` types. Cache preimages refuse a non-empty `having` or a non-UTC `timezone` rather than leave them out of the key; `"UTC"` normalizes as if absent, so no existing preimage changes.
  - `@hypequery/deployment`: the semantic data plane counts `having` conditions against `maxFilters` together with filters and enforced constraints, refuses a `timezone` on a dataset with no visible time field, and refuses `having` on a hidden measure exactly as it refuses selecting one.
  - `@hypequery/datasets`: the portable executor passes `having` and `timezone` to the dataset client.

- 5537990: Sub-day window and shift queries run on ClickHouse 25.x. The time-column type check selected an empty row tuple as a scalar, which servers before 26 refuse; it now selects the time element.
- Updated dependencies [d8829e6]
  - @hypequery/protocol@0.25.0

## 0.29.0

### Minor Changes

- 86f9207: Declaring `filters` on a dataset no longer makes the rest of its dimensions
  unfilterable. A dataset's filterable fields are now its declared filters plus
  every dimension not marked `filterable: false` (RFC 0024). A dimension that no
  declared filter is named after accepts the default operators, without null
  checks, unless filters declared on it list operators, in which case it takes
  theirs: declaring `plan_filter` on `plan` with `operators: ['eq']` also limits
  `plan` to `eq`.

  Relationship filters reach every filterable, non-SQL dimension of a
  `belongsTo` or `hasOne` target. Rehydrated deployment contracts, whose filter
  map lists only the declared filters, follow the same rule. Validation,
  enforced constraints, `buildDatasetInputSchema` and the `DatasetFilterFor`
  types all agree.

  This widens what queries accept. To keep a dimension out of filters, mark it
  `filterable: false`; an explicit empty `filters` map no longer disables
  filtering. Published catalogs and contracts are unchanged.

## 0.28.0

### Minor Changes

- 4847c9c: Add `buildClientContract(deployment, options)`, which turns a deployment contract (for example `publishToCloud`'s output) into a hashed client contract that `hypequery generate:client` reads. It follows the Python builder's rules: unknown nullability for local fields, tenant-key filters never advertised, operators narrowed by field type, portable time grains, and limits narrowed by each dataset. Relationship fields are not exported yet. Hosts pass their own routes, query ceilings and default timezone; `view: 'authorized'` with `include` marks a caller's view; `include` filters whole datasets only, so field-level narrowing stays with the host. Only datasets with an endpoint are exported, and a dataset with a field named `period` alongside a time field is rejected.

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

- 2b5ff4e: Three planner fixes that change results:

  - Base dataset columns are always qualified with the dataset source, not only
    when a relationship join is present. ClickHouse resolves an output alias
    before a column of the same name, so a dimension `status` reading column
    `country` captured a filter or selection on the real `status` column (silent
    wrong rows), and a measure named like its column (`amount: measure.sum('amount')`)
    broke any other measure or filter on that column with `ILLEGAL_AGGREGATION`.
  - Under a runtime scope of several tenants (`{ in: [...] }`) or all tenants
    (`{ scope: 'all' }`), relationship joins also match the tenant keys, so a key
    reused by another tenant no longer joins that tenant's row. `checkRelationships`
    counts (key, tenant) pairs under those scopes to match. Single-tenant SQL is
    unchanged.
  - Formula `divide` casts the dividend to Float64. Decimal division kept the
    dividend's scale and truncated, so `round(divide(revenue, nullIfZero(orders)), 2)`
    could come out one cent low and a Decimal share such as 0.685 read 0.68.

- Updated dependencies [17ffe2b]
  - @hypequery/protocol@0.24.2

## 0.27.0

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

## 0.26.0

### Minor Changes

- 5c6c96c: Publish `measure.merge` measures to the deployment contract (RFC 0022). A base
  measure may use `aggregation: 'merge'` with a `stateFunction` from the shared
  allowlist (now exported by `@hypequery/protocol`); it takes no filters or `sql`,
  and in contract 3 carries `approximate: true` exactly for estimating states.
  Deployments rehydrate merge measures, so hosted runtimes can serve
  pre-aggregated tables. A metric over a merge measure is still refused, because
  the expression grammar has no merge aggregate.

### Patch Changes

- Updated dependencies [5c6c96c]
  - @hypequery/protocol@0.23.0

## 0.25.0

### Minor Changes

- 3492dc9: Add enforced constraints to `createDatasetClient`: `context.runtime.constraints` takes RFC 0019 comparisons (a declared filter or a one-hop `relationship.field`) resolved from trusted context. They are ANDed onto every read of the dataset's source, in every query shape: aggregate, derived, `having`, window, shift, metrics, derived metrics and relationship joins. A constraint the dataset can't enforce refuses the call without describing the constraint. Constraints share the dataset's `maxFilters` ceiling with the caller (at most 32 per call), enter the result-cache key, and are refused on the deprecated semantic-backend path rather than dropped. The runtime tenant and constraints are now applied at a single source-scoping step (RFC 0020). Queries without constraints generate identical SQL and keep their cache keys.
- 18257df: Datasets can declare more than one time axis. `timeKey` stays the default; list the others in `timeKeys`, then select one per query with `timeKey`, on dataset and metric queries alike:

  ```ts
  const Orders = dataset("orders", {
    source: "orders",
    timeKey: "createdAt",
    timeKeys: ["shippedAt"],
    dimensions: {
      /* ... */
    },
    measures: { revenue: measure.sum("amount") },
  });

  await client.execute(Orders, {
    measures: ["revenue"],
    by: "month",
    timeKey: "shippedAt",
  });
  ```

  Typed queries narrow `timeKey` to the dataset's declared axes, so a misspelled axis is a compile error (exported as `DatasetTimeKeyNames`). The selected axis drives grains, window and shift measures, and their bounded-range checks. Timezone-free filters on any declared axis use the query timezone. The result cache keys an alternate axis separately; queries on the default axis keep their existing keys. Catalogs and contracts publish `timeKeys` only when a dataset declares alternates. `buildDatasetInputSchema` / `buildMetricInputSchema` take a new opt-in `timeKey` option, which Serve endpoints and `generateDatasetTools` enable, so other schemas and manifest hashes are unchanged. The deprecated `backend` path rejects alternate axes.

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

### Patch Changes

- db271b2: Fix to-date measures returning `null` on every row in a non-UTC query timezone when they are reached through a nested derived measure (the composite time-measure plan). The to-date start is now kept in the query timezone instead of the server's.
- Updated dependencies [ffc2610]
  - @hypequery/protocol@0.22.0

## 0.24.0

### Minor Changes

- 9d97163: Add semantic client contract v1 validation, canonical identities and strict HTTP/MCP query validation. Compile typed endpoint/tool schemas from public descriptors and test Python/TypeScript with the required shared conformance family. Existing catalog schemas keep their defaults.
- 4af1695: Add `measure.merge(stateFunction, field)` (and `merge()` for metric configs) to read `AggregateFunction` columns of AggregatingMergeTree tables with the matching `-Merge` combinator, for example `measure.merge('uniq', 'users')` renders `uniqMerge(users)`. Trailing and to-date windows merge states across buckets, so weekly distinct counts from daily states are exact to the state function. State functions are allowlisted; merges of estimating states are catalogued as `approximate`. Merge measures are refused with measure filters, raw `sql`, relationships, cumulative windows, semantic backends and deployment-contract publishing. `@hypequery/clickhouse` adds `mergeState(stateFunction, column, alias)` to the query builder; `QueryBuilderLike` gains it as an optional member.
- c1f1dd8: Add `final: true` to dataset definitions for ReplacingMergeTree and CollapsingMergeTree sources. Every query on the dataset, every join that targets it and `checkRelationships` read the source with ClickHouse `FINAL`, so unmerged row versions are no longer counted and soft-deleted keys (`ReplacingMergeTree(ver, is_deleted)`) disappear. Builders gain an optional `final()` protocol method; a final dataset is refused with a clear error on builders without it, on semantic backends, and when publishing to the deployment contract, which cannot carry the flag yet. Datasets without `final` generate identical SQL and keep their cache keys.
- afa5e81: Zod-backed schema builders and agent tools now have their own entry, `@hypequery/datasets/schemas`: `generateDatasetTools`, `toOpenAITools`, `toAISDKTools`, `toMcpTools`, `buildDatasetInputSchema`, `buildMetricInputSchema`, `buildCanonicalSemanticQuerySchemas`, `toSemanticJsonSchema`, `buildDatasetInputProtocolSchema`, `buildMetricInputProtocolSchema`, `zodToProtocolSchema`, `ProtocolSchemaAdapterError` and `buildClientContractQuerySchemas`. Their root-entry re-exports still work and are marked `@deprecated`; 1.0 removes them, and Zod becomes an optional peer dependency needed only by `/schemas`.

  Datasets now depends on `zod@^4.6.6` (was `^3.22.4`), which clears GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized arrays). Zod was only used to build datasets' own schemas, so this needs no change from you. The generated JSON Schemas and `manifestHash` are unchanged. Two visible differences: validation messages for an unknown field now list the valid options (`Invalid option: expected one of …` instead of `Invalid enum value`), and `zodToProtocolSchema` accepts schemas from Zod 3 or Zod 4.

- 68b0aa8: Add `assertDeployable(dataset)`, which refuses derived measures the deployment contract cannot carry (a reference to another derived measure, or a literal anywhere other than `round` decimals or a `coalesce` fallback) with an error naming the dataset and measure, for example `orders.doubled: a numeric literal cannot be an arithmetic operand in a deployable formula`. `buildProtocolDeploymentContract`, and so `hypequery deploy`, runs the check before building the contract instead of failing later with only a contract path such as `$.datasets[2].measures[19].expression.right`.

### Patch Changes

- bc14e60: Add `toSQLWithPlaceholders(placeholder)` to the query builder: it compiles the query and writes each bound value through the callback, in SQL order, so a caller can number placeholders when embedding the statement in a larger one. `@hypequery/datasets` adds it as an optional `QueryBuilderLike` member, used only by datasets dialects that number placeholders. ClickHouse datasets queries keep using `toSQLWithParams`, so existing builders and generated SQL are unchanged.
- aa10003: Exclude internal runtime and type-test programs from published package tarballs while preserving public runtime and declaration exports.
- 91804f0: Fix the `dataset()` JSDoc example so the `belongsTo` join names the physical `customer_id` column rather than the `customerId` dimension; relationship `from`/`to` keys are columns, and the dimension name fails at query time.
- 3661a84: Bind time-measure (window and shift) axis bounds as query parameters instead of writing them into the SQL text. `compileDataset()` and `toSQL()` now show `parseDateTime64BestEffort(?, …)` with the caller's bounds in `parameters` (and in each preflight statement's parameters). The statement ClickHouse executes is unchanged.
- 87ed4ad: Route every ClickHouse-specific SQL spelling in the datasets planner (time grains and arithmetic, timezone conversion, time-measure guards and series expansion, window aggregates, measure-filter literals, formula rendering and row packing) through the internal datasets SQL dialect. Generated ClickHouse SQL is unchanged. A custom `datasetSqlDialect.quoteIdentifier` hook now also applies to time-measure (window and shift) queries.

  `GRAIN_FUNCTIONS` is deprecated: grain SQL is engine-specific and no longer read by the planner. Use `SUPPORTED_TIME_GRAINS` to enumerate grains.

- 8201f86: Render derived metric formulas through the datasets SQL dialect, the same renderer derived measures use, instead of `FormulaExpr.toSQL()`. Generated SQL changes only in parenthesization (`(a) / (NULLIF(b, 0))` becomes `(a / NULLIF(b, 0))`); results are unchanged. A derived metric formula that references an input not declared in `uses` is now rejected rather than written into the SQL. `FormulaExpr.toSQL()` itself is unchanged.
- 9f19fc3: Quote every alias the datasets planner generates — dimension, `period`, measure and metric aliases, and the GROUP BY, ORDER BY and outer-query references to them — so names that are SQL keywords (`rows`, `order`, `end`, `window`, …) work and engines that fold unquoted case keep the semantic name. `compileDataset()` and `toSQL()` show the backtick-quoted aliases; result row keys are unchanged. Custom `QueryBuilderLike` implementations receive these aliases already quoted and must insert them verbatim.
- fcf39bb: Preserve NULLs for unmatched related dimensions and related-dimension filters independently of ClickHouse `join_use_nulls`, including queries that select no related measure. Every relationship join now projects the target with a `_hq_match` marker, and a joined dimension such as `customer.tier` renders as `if(isNotNull(customer._hq_match), customer.tier, NULL)` in SELECT, GROUP BY, ORDER BY, WHERE and measure filters. An order whose customer is missing or belongs to another tenant groups under `NULL` instead of `''`/`0`, and a `neq` filter on a joined dimension excludes it, matching the Python package and standard SQL semantics.
- 2a9ac25: Accept ISO 8601 instants in timestamp filters. A value carrying `Z` or an offset, such as `new Date().toISOString()` produces (`2026-02-01T00:00:00Z`, `2026-02-01T00:00:00.000Z`), previously failed in ClickHouse with "Cannot convert string ... to type DateTime64". The datasets planner now rewrites such a value to its wall clock in the zone the column is compared in, so it selects the same rows as the equivalent offset-free form and matches the Python planner. Offset-free values (`2026-02-01T00:00:00`, `2026-02-01 00:00:00`, `2026-02-01`) are bound unchanged and still read as local time in the query timezone.
- c413f61: Two parity fixes with the Python SDK:

  - A dimension declared `groupable: false` is now refused as a query dimension, locally and through a relationship (`Dimension "x" is not groupable.`). It can still be filtered on. Serve's input schemas already excluded these dimensions; direct client queries didn't.
  - `buildProtocolDeploymentContract` lists datasets by name, so the deployment contract and its identity no longer depend on the order the datasets are passed in. A deployment whose datasets weren't already in name order gets a new, stable identity once.
  - Protocol artifacts now order names with a fixed collation (underscore, digits, then letters without case, lowercase first) instead of the host's `localeCompare`, matching Python's `portable_name_key`. Contracts and their identities no longer change with the machine's locale; under the default locale the order is unchanged.

- cbf8691: MCP tools refuse a `limit` above the endpoint's `maxLimit` with `MCP_INVALID_ARGUMENTS` instead of silently clamping it, so an agent never mistakes a shortened page for the whole answer. Tool schemas built from a client contract advertise that ceiling as the `limit` maximum, and `validateProtocolClientQuery(..., 'mcp')` enforces it. HTTP requests keep clamping, as both Serve implementations do.
- e32fa97: Upgrade `@noble/hashes` to v2. Hash outputs are unchanged.
- dbee699: Refuse number filter values that aren't safe integers (beyond ±2^53). Number filters bind as Float64, so such a value is already rounded and silently matched nothing against an exact `Int64` or `UInt64` id. Declare a large id as `dimension.string()` to filter it exactly.
- bb910a4: Dataset and metric endpoints now enforce the related dataset's own policy. Previously a query on one served dataset could read fields of a related dataset through a relationship, such as `shipment.carrier` on `orders`, even when the caller failed that dataset's own endpoint's `requiredRoles`, `requiredScopes` or auth requirement. Such a query now answers `403 FORBIDDEN` before it is planned. The check covers measures whose fixed filters read a related field, directly or through a derived measure, including the measures an omitted `measures` list selects. A related dataset with no local auth setting inherits the API's global auth, as its own endpoint does, and policies are matched to the related dataset definition itself rather than to any dataset sharing its name. Related datasets that are not served as their own entry are unaffected, so existing APIs keep working unless they relied on reading a protected dataset through another one.
- 636b46f: Refuse timestamp filter values that are not a real ISO 8601 date or date-time, such as `2026-13-45`, `2026-02-30`, `yesterday`, `20260201` or `2026-01-31 12:00`. `validate()` reports them and execution fails before planning. ClickHouse read some of these as a different instant instead of failing: `2026-13-45` became 1900-01-01 and `2026-02-30` rolled into March, so queries silently returned wrong totals. Accepted forms are `YYYY-MM-DD`, or `YYYY-MM-DD[T ]hh:mm:ss[.fraction]` optionally followed by `Z` or `±hh:mm`, which includes `Date#toISOString()` output. `like` patterns on timestamp fields are unchanged.
- Updated dependencies [9d97163]
- Updated dependencies [e0f9c6e]
- Updated dependencies [cbf8691]
- Updated dependencies [e32fa97]
  - @hypequery/protocol@0.21.0

## 0.23.1

### Patch Changes

- Updated dependencies [d1e4194]
  - @hypequery/protocol@0.20.0

## 0.23.0

### Minor Changes

- 489a658: Support composite equality keys in dataset relationships using a non-empty keys array while preserving existing from/to definitions. Compile all pairs as a single-match AND join through the key-pair form of `leftAnyJoin` (`@hypequery/clickhouse` >= 2.13.0), preserve tenant scoping and related-measure inputs, and check uniqueness of full non-NULL target tuples. Retain all key pairs in catalogs and portable contract round-trips. Declare `@hypequery/clickhouse` >= 2.13.0 as an optional peer dependency of datasets. Existing `{ from, to }` relationships are unchanged and are not subject to the composite identifier rules. Portable contracts only carry `keys` for two or more pairs, and `keys[0]` must match `from`/`to`.
- 064661f: Dataset queries accept `having` conditions on aggregated measure values (HQ-329):

  ```ts
  await analytics.execute(Orders, {
    dimensions: ["customerId"],
    measures: ["revenue"],
    having: [{ measure: "revenue", operator: "gt", value: 10_000 }],
  });
  ```

  Each condition must reference a selected measure, including derived measures.
  Operators are `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `between`, `in` and `notIn`.
  Values are finite numbers bound as parameters. Conditions are applied after
  grouping and before ordering and limits. Queries with `having` bypass the result
  cache until the shared cache-key preimage covers conditions, as in the Python SDK.
  A dataset's `limits.maxFilters` bounds filters and having conditions together.
  Queries that select window or shift measures, and the deprecated semantic backend
  path, reject `having`. Generated input schemas accept `having` only when built
  with `{ having: true }`, so existing schemas and manifest hashes are unchanged.

- 0d88c0e: Catalogs and semantic contracts now include each derived measure's inputs (`uses`) and expression, so changing a formula changes the snapshot hash. **Datasets that already declare derived measures report a new semantic contract `contentHash` after upgrading**, including the one Serve's contract endpoint publishes; consumers that compare it to detect definition changes will see one change. Definitions without derived measures are unchanged, as are result-cache keys and deployment contracts. Shared fixtures now pin Python derived-measure authoring to the same deployment and semantic contract output.

### Patch Changes

- aada8f3: `dataset()` now validates filter definitions before any query can use them.
  A measure filter's `field` must be a declared dimension or filter, or a safe
  column identifier (optionally `<relationship>.<field>`), and a declared filter's
  `field` must be a declared dimension or a safe column identifier. Unsupported
  operators are rejected in both places. Previously these values were rendered
  into SQL unchecked. Definitions that put SQL text in a filter `field` now fail at
  construction: declare a dimension with `sql` and filter on that dimension.
- 03ba7f2: Fix calendar shifts (`month`, `quarter`, `year`) on a partial `week` bucket.
  When a query filter cut a week short, its lower bound was shifted on its own
  while its upper bound stayed anchored to the shifted week. A week starting
  mid-way could get an empty range and read `null` even when the prior period had
  rows, and a week cut on both sides could count rows from days it never covered.
  Both bounds are now placed inside the shifted week: a whole week still maps to
  its start minus the interval plus seven days, and a partial week maps to the
  matching slice. Shifted formulas (derived, windowed and cumulative measures
  under a shift) are fixed the same way.
- Updated dependencies [489a658]
  - @hypequery/protocol@0.19.0

## 0.22.0

### Minor Changes

- 0841d1c: Add `compileDataset` to preview the same dataset compilation path used by
  execution, including effective row limits, pagination overfetch, measure
  dependencies and time-axis preflight statements. Structural diagnostics and JSON
  serialization omit SQL, parameter values and tenant identifiers.

  Add `createPortableSemanticRuntime` for provider-side compilation and execution
  over the same activated catalog, and expose a tested capability matrix that
  separates protocol representation from TS, Python and Cloud implementation
  support. Existing logical SQL and portable executor APIs remain available.

- 9b5b523: Support one-hop relationship base measures in dataset queries through the query-builder client. Allow duplicate-insensitive aggregates through belongsTo and all base aggregates through declared hasOne relationships, preserve tenant and fixed-filter scoping, and exclude unmatched target rows from aggregate inputs. Advertise safe names and approximate metadata in runtime catalogs and input schemas, with typed projections through Serve and React.
- f30add1: Preserve dataset filter allowlist names and field-specific operators through dataset and metric queries, Serve API inputs, and React hooks. Generated filters respect `filterable: false`, and one-hop relationship filters follow the target allowlist. Filter helpers retain operator literals.

  Prevent normal dataset execution from falling through to the legacy dynamic-query overload; explicit result-row generic calls remain supported. Fix Serve in-process execution input inference so its optional schema storage property no longer widens typed inputs to unknown.

### Patch Changes

- 339deef: Snapshot dataset and metric query inputs and tenant runtime before cache lookup,
  so caller mutations during an asynchronous store read cannot cache another
  tenant's result under the original tenant's key.
- 1effbb2: Add an optional datasets SQL rendering hook to query builder factories, with a
  ClickHouse default that preserves existing SQL. Resolve the hook from runtime
  builder overrides and route existing quoted identifiers through it as the
  foundation for subsequent dialect extraction.
- 339deef: Reject unsupported semantic filter operators and invalid sort directions at
  runtime, including direct SDK inputs, before compilation or cached execution.
  Render sort directions through a closed mapping instead of interpolating input.

## 0.21.0

### Minor Changes

- 7c009de: Support calendar month, quarter, and year shifts at finer query grains. Clamp
  missing dates to the target month's last day, preserve full bucket widths and
  partial local endpoints, and exclude unmapped source buckets from dimension
  populations. Catalog grain metadata uses the same validation rules.
  Calendar shifts at minute and hour grains reject nonexistent local times in the
  target period instead of silently reusing an adjacent bucket.
- 97ee149: Allow period comparisons to wrap windows, formulas, and other comparisons, with recursive formula dependencies and inherited catalog grain requirements.

### Patch Changes

- 40ac480: Refresh production dependencies. Keep the ClickHouse adapter compatible with the client packages' bundled setting types.
- Updated dependencies [a8e502e]
  - @hypequery/protocol@0.18.0

## 0.20.0

### Minor Changes

- f9205cb: Add `measure.shift` for period comparisons through the query-builder client. Shifted measures share window time-axis validation, gap filling, filters, tenant scope, and derived formulas. Catalogs and agent projections expose their intervals and time-range requirements.

  Reject shifted source ranges that cross a skipped local calendar bucket, including empty populations, rather than duplicating comparison values.

  Comparisons match partial query ranges and preserve endpoint operators. Catalogs and agent projections expose compatible grains for time measures and their formulas.

- 0846e87: The result cache now stores entries under opaque RFC 0009 / RFC 0013 keys instead of readable query signatures. Tenant ids, filter values, and table names no longer appear in store keys, and keys match the Python SDK's for the same release, query, and tenant.

  New optional `cache` options:

  - `secret`: the RFC 0013 key secret. When omitted, a random secret is generated per client.
  - `project` and `environment`: the key namespace.
  - `keyVersion`: increment when rotating the secret.
  - `definitionIdentity`: the deployed bundle identity, to share entries across runtimes.

  An empty or short secret, or an invalid namespace, now throws when the client is created.

  Migration:

  - **Default in-memory cache:** no action needed.
  - **Shared stores (e.g. Redis):**
    - Existing entries become unreachable after upgrading, so the cache starts cold once and old entries expire by TTL.
    - Set `cache.secret` to the same 32+ random bytes on every instance to share entries across instances. Without it, each client keeps its own entries and logs a one-time warning.
  - **Tenant-less datasets queried under a runtime tenant:** entries are now partitioned by that tenant, which is stricter than before.
  - **Tools that read or pattern-match store keys:** keys are now opaque `hq1.…` strings. Use `clearCache()` or a store-level flush instead of key patterns.
  - `buildDatasetQuerySignature` and `buildMetricQuerySignature` remain exported, but are deprecated and no longer used for keys.

- e3ef451: Add typed authoring definitions for trailing, to-date, and cumulative dataset measures. Validate base-measure references and cumulative aggregation support, and reject execution and Cloud publishing until RFC 0015 window planning is implemented.

  Exclude window-dependent derived measures from executable catalogs and query schemas until window planning is available.

  Keep base, derived, and window definitions together in the returned dataset's `measures` registry. Retain `derivedMeasures` as a deprecated compatibility alias, while default queries and standalone metrics continue to use only base measures.

- 6e883b5: Execute trailing, to-date, and cumulative dataset measures through the query-builder client, including sparse-series filling, lookback filters, and derived formulas. Expose window parameters and time-range requirements in catalogs and agent projections. MCP dataset guides list these measures with their time-axis requirements.

  Reject ranges that cross a skipped local calendar bucket, including window lookback, instead of generating duplicate buckets and incorrect totals.

- b3a2966: Add an execution `timezone` to dataset and metric queries, with a client default
  and UTC as the fallback. Buckets, local time-key filters, windows, and period
  comparisons use the selected IANA timezone. Cache entries are separated by
  execution timezone, and Serve and MCP accept query overrides.

  Remove the metadata-only `timezone` field from semantic definitions. Set it on
  `createDatasetClient` or the query instead.

### Patch Changes

- Updated dependencies [cc877bc]
  - @hypequery/protocol@0.17.0

## 0.19.0

### Minor Changes

- 091b8a6: Add `approxCountDistinct` (RFC 0015, HQ-77):
  - `measure.approxCountDistinct(field)` and the `approxCountDistinct` aggregation helper estimate distinct counts with ClickHouse `uniq`, including with measure filters.
  - The ClickHouse query builder gains `.approxCountDistinct(column, alias?)`.
  - Catalogs, the semantic contract, and the agent-safe catalog mark approximate measures, and derived measures that use them, with `approximate: true`.
  - The in-memory backend computes the count exactly.
  - Publishing to Cloud refuses approximate measures with an actionable error until deployment contract 3 is emitted.
- 1740f23: Add dataset segments (RFC 0015, HQ-77). `dataset(..., { segments })` declares named row filters, each an AND of comparisons over the dataset's own dimensions, and queries select them with `segments: [...]`.
  - Segments may use dimensions that callers cannot filter on. They cannot traverse relationships or constrain the tenant column, and they are validated when the dataset is defined.
  - They apply on every execution path, and the result cache key includes their resolved definitions.
  - Catalogs, the semantic contract, and the agent-safe catalog list segment names, labels, and descriptions, never their conditions.
  - Publishing refuses datasets with segments until deployment contract 3 is emitted.
- c48b1b0: Add `minute` and `hour` time grains (RFC 0015, HQ-77). They bucket with `toStartOfMinute`/`toStartOfHour` and appear in catalogs, semantic query schemas, and the local MCP tools.

  A new `timeGrains` dataset option restricts the grains a dataset supports, for example to refuse sub-day buckets on a `Date` time key. Queries, `.by()`, and the catalog honor it.

  Publishing to Cloud still emits deployment contract 2:

  - it refuses a sub-day `defaults.timeGrain` or pinned metric grain with an actionable error;
  - it refuses dataset-level `timeGrains` restrictions it cannot preserve;
  - published metric grain lists and rehydrated datasets stay at `day` through `year`.

- 9bd5e10: Portable execution now names why it excluded a surface. `UnsupportedContractFeatureError` and `PortableExecutionUnsupportedError` carry a `reason` from the new `UNSUPPORTED_CONTRACT_REASONS` export (for example `HQ_PORTABLE_AMBIGUOUS_MEASURE_SQL` or `HQ_PORTABLE_DERIVED_METRIC_WITHOUT_FORMULA`), alongside the unchanged `HQ_SEMANTIC_UNSUPPORTED_CAPABILITY` code. Existing constructors remain valid.
- 9239794: Relationship joins no longer fall back silently. A query builder without `leftAnyJoin` now rejects relationship-qualified queries with a clear error instead of downgrading to a fan-out `leftJoin`. The in-memory backend refuses duplicate to-one target keys and never matches `NULL` keys. The new `checkRelationships(dataset, { queryBuilder })` reports `belongsTo`/`hasOne` targets whose join key is not unique.

### Patch Changes

- b085b08: Expose dataset segments on every query surface. Semantic input schemas, and therefore OpenAPI and the MCP tools, accept `segments` as an enum of the dataset's declared names. Serve dataset and metric endpoints, and the MCP `query_dataset`/`query_metric` tools, forward them to the query. Typed dataset and metric inputs infer declared segment names, including through Serve and React; MCP argument types can opt into a dataset-specific type. Datasets without segments keep their existing schemas.
- Updated dependencies [74f4843]
- Updated dependencies [5d798f4]
- Updated dependencies [1ddd78b]
- Updated dependencies [2ddef5b]
  - @hypequery/protocol@0.16.0

## 0.18.0

### Minor Changes

- cf9e556: Add `publishToCloud({ datasets, access })` to declare a validated, dataset-only Cloud
  deployment without a Serve API. Dataset init now creates `analytics/cloud.ts`.
  Named metrics are rejected until Cloud supports their publication explicitly.
  An authenticated access policy is required, with optional per-dataset overrides,
  so a migration cannot silently discard Serve role and scope requirements.

  The CLI `deploy` and `deployment:build` commands now consume that explicit
  Cloud publication. They no longer compile a Serve API module or bundle Serve
  runtime handlers. The unused Serve-to-Cloud contract compiler and its
  compatibility diagnostics are removed. Local Serve and MCP development remain.
  Existing prebuilt bundles can still be verified and submitted with
  `deployment:validate` and `deployment:submit`.

### Patch Changes

- bcedb68: `compilePortableSqlExpression` now reports every non-portable input as an issue instead of throwing `ProtocolExpressionError`. The inputs that previously threw were LIKE patterns that aren't string literals, arithmetic chains deeper than 16 levels, AND/OR chains with more than 100 operands, IN lists of negative numbers past the node limit, and string literals with control characters or unpaired surrogates.
- 343377b: An "Unexpected character" issue for an emoji or other astral character now names the whole character and spans both of its UTF-16 code units. Previously it quoted half a surrogate pair.
- Updated dependencies [827d32c]
- Updated dependencies [8dcaf88]
- Updated dependencies [9c5275b]
- Updated dependencies [384b808]
- Updated dependencies [83d601f]
- Updated dependencies [39ef77a]
  - @hypequery/protocol@0.15.0

## 0.17.1

### Patch Changes

- 7b5ccd7: Enforce the joined dataset's filter exposure and allowed operators for relationship-qualified filters, including generated query schemas.

## 0.17.0

### Minor Changes

- 18a59de: Allow dataset queries to select dataset-owned derived measures alongside base measures. Derived values are computed after aggregation and before ordering and pagination, and are included in local dataset catalogs and query schemas.
- f4b30e1: Serve datasets from the deployment contract. The semantic data plane, operation validation, authorization projection, and portable executor all consume this contract. Standalone metric targets are not deployed. `AuthorizedDeploymentProjection.advertised` is removed; `queryable` now determines whether a dataset appears in the catalog.
- 623136a: Build and rehydrate deployment contracts, including derived measures. Local dataset adapters and metrics remain available. Use one shared SQL-expression validator for dataset fields and query implementations.
- ec62f1d: Add dataset-owned derived measure definitions alongside base measures in the
  `measures` authoring object, with definition-time validation while preserving
  standalone metric APIs.

### Patch Changes

- Updated dependencies [3eeebb2]
- Updated dependencies [623136a]
  - @hypequery/protocol@0.14.0

## 0.16.0

### Minor Changes

- 8bfd22f: Emit semantic input schemas as `ProtocolSchema`, so a hosted registry stops
  rebuilding them.

  `buildDatasetInputProtocolSchema` and `buildMetricInputProtocolSchema` return
  the same shape `buildDatasetInputSchema` and `buildMetricInputSchema` already
  produce, in the protocol's own schema format.

  A hosted gateway advertises one endpoint per dataset and per metric, in
  `ProtocolSchema`. Without this it has to rebuild that shape by hand — which is a
  second generator of the knowledge `CORE-03` exists to keep in one place, and it
  drifts silently rather than loudly: an advertised field the validator rejects,
  or a row ceiling the data plane does not apply. Deriving both from one catalog
  makes that class of bug impossible instead of merely unlikely.

  `zodToProtocolSchema` and `ProtocolSchemaAdapterError` move from
  `@hypequery/serve` to `@hypequery/datasets`, beside the builders they convert.
  `@hypequery/serve` re-exports both, so nothing importing them changes.

  The adapter also learns shape-preserving Zod refinements. A protocol schema
  cannot express a cross-field rule such as "at least one dimension or measure",
  but the rule remains enforced by the Zod validator the data plane runs.
  Transforms and preprocessors remain unsupported because they can change the
  output or accepted input shape and would make the advertised contract
  inaccurate.

## 0.15.0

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

- f72bba8: Add `queryableDatasets` to `buildCanonicalSemanticQuerySchemas` options: the
  datasets that may be named as a direct query target, defaulting to all of them.

  A dataset left out still contributes its metrics and can still be joined to; it
  is only withheld from the `query_dataset` schema. That split exists because a
  deployment contract authorizes a dataset and each of its metrics through
  separate endpoint policies, so a caller can be entitled to a metric on a dataset
  it may not query directly. Compiling one schema for both cases would either
  advertise a target the caller cannot use or hide a metric it can.

### Patch Changes

- Updated dependencies [f639bd4]
- Updated dependencies [0ba2fa6]
  - @hypequery/protocol@0.13.0

## 0.14.0

### Minor Changes

- 9289c14: Add a typed dataset publishing builder for attaching and aliasing named metrics without object spreading, and re-export it from Serve's dataset API.
- a061a60: Add `rehydrateProtocolDatasets()`, which rebuilds executable datasets from a
  validated deployment contract — the inverse of `buildProtocolDatasetContract`.
  This is what makes decision 0005's portable native execution possible: a runtime
  resolves a dataset from the active contract and plans with the existing semantic
  planner, loading no customer module.

  Rehydration routes through the public `dataset()` factory, so a rebuilt dataset
  is constructed by the same code path as an authored one. Contract → catalog →
  contract is an identity, and a rebuilt registry projects the same agent-safe
  catalog as the contract it came from.

  A rebuilt metric is pinned to the dimensions, filters, and grains the contract
  declared rather than re-deriving them from the dataset, so rehydration cannot
  widen what a deployment published. Anything portable execution cannot rebuild —
  a derived metric, whose symbolic expression contract v1 does not carry — throws
  `UnsupportedContractFeatureError` instead of executing an approximation.

- 3689e0f: Enforce `limits.maxResultSize` for queries that set no limit of their own. Query validation already rejected a limit _above_ the ceiling, but both validators guard on `query.limit != null`, so an unbounded query skipped the ceiling entirely and streamed whatever the table held. A ceiling that only binds callers who happened to name a limit is not a ceiling. Bounding is reported in `meta.resultLimit`, never applied silently — a caller who asked for everything and received 1,000 rows could not otherwise tell a bounded answer from a complete one.

  Add `cache` to `DatasetConfig`: a declared result-cache policy with `ttlMs` (the default when the caller and client supply none) and `maxTtlMs` (a ceiling on any caller- or client-supplied TTL, and on the stale-while-revalidate window layered on it). Whether a result is still-filling or already final is known by whoever defined the model, not by a caller three packages away. A call may still shorten the window or bypass the cache entirely; it can never extend one past `maxTtlMs`. The precedence rule mirrors `resolveCompiledDeadline` in `@hypequery/clickhouse`. `maxTtlMs` clamps the client-level default as well as call-level values, and bounds the _total_ servable age (`ttlMs + staleWhileRevalidateMs`) rather than each window separately. It is a ceiling, not a default: when no layer supplies a TTL, the result stays uncached.

- be0a850: Validate dataset definitions structurally when `dataset()` is called, instead of letting a malformed model fail on the first query that reaches the broken part of it. Datasets are normally defined at module scope, so an invalid one now fails at import — in the build, in CI, and in the first test that touches the module.

  `source`, `tenantKey`, `timeKey`, dimension columns and measure fields are checked as SQL identifiers, since each is interpolated into generated SQL. `tenantKey` matters most: it becomes a predicate on every query against a tenant-scoped dataset, and a typo previously constructed cleanly.

  Raw `sql` expressions on dimensions and measures are rejected when they carry a statement terminator or comment opener (`;`, `--`, `/*`), because the value is spliced into a larger expression. A declared `dependencies` entry the expression never references is also rejected — the definition would otherwise claim to read a column it does not read.

  Dimension and measure names are checked as identifiers too, since they appear in query inputs, generated tool schemas, and protocol artifacts. Previously a name was only checked indirectly, via the column it defaulted to, so the same bad name passed or failed depending on whether an explicit `column` was set.

  `limits` values must be positive integers.

- 3a28cf0: Enforce `groupable: false` in generated query schemas. A dimension declared
  non-groupable — typically one that exists only to back a measure — is no longer
  accepted as a `dimensions` or `orderBy` selection by `query_dataset` or
  `query_metric`. It previously passed schema validation even though the
  agent-safe catalog hid it, so a dataset advertised one set of dimensions and
  accepted another.

  This applies across a queryable relationship too: a target dimension marked
  non-groupable is no longer offered as `<relationship>.<dimension>` grouping key.

  Filterability is unaffected: a dimension that is filterable but not groupable
  remains usable as a filter field, locally and over a relationship.

- 916eef3: Propagate semantic query cancellation through the datasets client and ClickHouse
  semantic backend, and enforce MCP query deadlines and serialized-response byte
  ceilings with stable budget error classifications.
- 969bea6: Add bounded agent-oriented descriptions, examples, synonyms, formats, units, currency, timezone, freshness, ownership, sensitivity, and query defaults across dataset catalogs and deployment contracts.
- 3a28cf0: Add deterministic agent-safe catalog projections for local datasets and portable deployment contracts, with physical diagnostics isolated behind an explicitly authorized trusted-debug API.
- d347f89: Add a canonical catalog-derived semantic query schema compiler with shared Zod
  validators, JSON Schemas, exact field and operator constraints, bounded closed
  objects, and deterministic manifest hashing. Migrate Serve and MCP query schemas
  to the shared compiler.

### Patch Changes

- Updated dependencies [abd39a9]
- Updated dependencies [969bea6]
- Updated dependencies [7a1a5c6]
  - @hypequery/protocol@0.12.0

## 0.13.6

### Patch Changes

- 6c1bcb6: Normalize non-null dataset measure and metric results to strings across query-builder and in-memory execution, preserve SQL nulls, and update public result types to `string | null`.

## 0.13.5

### Patch Changes

- 8d08644: Declare `zod` as an optional peer dependency so package managers warn when a
  zod 4 install is hoisted over the zod 3 these packages build against.

  Both packages depend on `zod@^3` but declared no peer range, so
  `npm install @hypequery/serve zod` silently resolved zod 4 at the top level with
  no warning. The first `query({ input: z.object(...) })` then failed to compile
  with `Type 'ZodObject<...>' is missing the following properties from type
'ZodType<any, any, any>': _type, _parse, _getType, _getOrReturnCtx, and 7 more`,
  which gives no hint that a version mismatch is the cause.

  The peer is marked optional, so nothing breaks for consumers who never install
  zod directly. Quick Start now pins `zod@^3` in its install commands.

## 0.13.4

### Patch Changes

- Updated dependencies [920878a]
- Updated dependencies [643abff]
  - @hypequery/protocol@0.11.0

## 0.13.3

### Patch Changes

- e370da0: Refresh every npm package page with a concise README and complete HypeQuery homepage and repository metadata.
- Updated dependencies [e370da0]
  - @hypequery/protocol@0.10.2

## 0.13.2

### Patch Changes

- Updated dependencies [24e0bd5]
  - @hypequery/protocol@0.10.0

## 0.13.1

### Patch Changes

- f4be6bb: Fix tenant isolation when a tenant-less base dataset joins a tenant-scoped
  relationship target. Joined results are now partitioned per runtime tenant in
  the result cache, and queries that activate a tenant-scoped relationship must
  provide a runtime tenant or the explicit trusted cross-tenant scope. Queries
  that touch no tenant-scoped target continue to share cache entries as before.

## 0.13.0

### Minor Changes

- 05ebed8: Add a SQL portability compiler that parses the supported ClickHouse SQL-expression subset into RFC 0003 expression ASTs, returning source-located incompatibility issues for unsupported syntax with bounded input size, depth, and node limits.

## 0.12.7

### Patch Changes

- Updated dependencies [04abd3c]
  - @hypequery/protocol@0.9.0

## 0.12.6

### Patch Changes

- Updated dependencies [7097da6]
  - @hypequery/protocol@0.8.0

## 0.12.5

### Patch Changes

- Updated dependencies [9a8ac57]
  - @hypequery/protocol@0.7.0

## 0.12.4

### Patch Changes

- Updated dependencies [268818b]
  - @hypequery/protocol@0.6.0

## 0.12.3

### Patch Changes

- Updated dependencies [3a8cad6]
  - @hypequery/protocol@0.5.0

## 0.12.2

### Patch Changes

- Updated dependencies [b92a0a1]
  - @hypequery/protocol@0.4.0

## 0.12.1

### Patch Changes

- Updated dependencies [05d2a4d]
  - @hypequery/protocol@0.3.0

## 0.12.0

### Minor Changes

- 28e998f: Add the portable Dataset deployment contract, strict protocol validation, and
  Dataset/Serve adapters for producing deployment artifacts from existing
  definitions.

### Patch Changes

- Updated dependencies [28e998f]
  - @hypequery/protocol@0.2.0

## 0.11.0

### Minor Changes

- a84beb8: Add cache observability to the semantic query cache: `SemanticQueryCache.getStats()` (hit/miss/stale counters, hit rate, clear support) and `clear()`, exposed on `DatasetClient` as `getCacheStats()` and `clearCache()`. Counters are per client instance; bypassed calls are not counted.

  Compatibility note: `getCacheStats()` and `clearCache()` are **required** members of the exported `DatasetClient` interface. Clients created by `createDatasetClient` gain them automatically, but hand-rolled implementations or test doubles that `implements DatasetClient` must add both members (delegating to a `SemanticQueryCache`, or returning empty stats and `false`) to compile after upgrading. This ships as a minor deliberately: the package is 0.x, where interface-breaking additions land in the minor slot, and the members are not optional so consumers never have to guard against `undefined`.

## 0.10.0

### Minor Changes

- 379998a: Add analytical dataset measures for percentiles, medians, argMax/argMin, sample standard deviation, and sample variance. The measures execute through the ClickHouse builder, ClickHouse semantic backend, and in-memory backend, and are surfaced in dataset catalogs and semantic contracts.

## 0.9.0

### Minor Changes

- b6b5111: Relationship-aware semantics: to-one relationships are now queryable end to end, and every metadata surface advertises them.

  **Querying (`@hypequery/datasets`, `@hypequery/clickhouse`):** dataset and metric queries can select, filter, and order by to-one related fields one hop deep (`dimensions: ['customer.country']`). Traversal executes as a ClickHouse `LEFT ANY JOIN` (new `leftAnyJoin` query-builder method), so base rows survive, duplicate target join keys can never fan out aggregates, and production matches the in-memory backend's first-match semantics. When runtime tenancy is active, joined targets with a `tenantKey` are scoped inside the join condition. `hasMany` remains metadata-only, and result row types include qualified fields (`row['customer.country']` is typed).

  **Metadata:** the catalog and semantic contract expose `queryable` and `fields` per relationship (replacing `execution: 'metadata_only'`; `SEMANTIC_CONTRACT_VERSION` is now 2). Generated agent tools, Serve's Zod/OpenAPI input schemas, and MCP `get_dataset_schema` all advertise the same qualified field names the validators accept — including for config-shaped datasets in MCP. Serve no longer advertises dimensions as filterable when a dataset explicitly declares `filters: {}`.

  **Validation:** `dataset()` now rejects relationship names that match the dataset's source table (the join alias would shadow the base table) or contain dots — both configurations previously failed confusingly at query time.

  **Deprecations (no removals, no behavior changes):** the plan/backend execution path is frozen in favor of `createDatasetClient({ queryBuilder })`. `createBackend`, the `backend` client option, `createInMemoryBackend`, and the `PlanNode`/`SemanticBackend` protocol exports are `@deprecated` and receive bug fixes only.

## 0.8.0

### Minor Changes

- 53f6149: Type semantic query measure and metric values as `string` instead of `number`.

  ClickHouse serializes aggregate results (`UInt64`, `Decimal`, ...) as strings
  over JSON, and the query builder already types aggregation outputs as `string`.
  The dataset/metric result row types (`DatasetRow`, `DatasetRowFor`, `MetricRow`,
  `MetricRowFor`, and the `@hypequery/react` hook rows inferred through
  `@hypequery/serve`) previously typed those same values as `number`, so a typed
  row claimed `revenue: number` while the runtime handed back `"1234.56"`. The
  types now match runtime.

  `createInMemoryBackend` now serializes measure/metric values as strings too, so
  it stays a faithful double of the ClickHouse backend (values are still computed
  and ordered numerically — only the emitted columns are stringified).

  **Breaking (types only):** code that assigned a measure or metric value
  straight into a `number` — e.g. `const revenue: number = row.revenue` — will no
  longer compile. Parse at the edge instead: `Number(row.revenue)` (or
  `parseFloat`). Dimension values are unchanged; only aggregated measure/metric
  columns are affected.

## 0.7.0

### Minor Changes

- 4fed0a7: Semantic query result caching keyed by the query signature.

  `createDatasetClient` accepts `cache: { ttlMs, staleWhileRevalidateMs, maxEntries, store, scope }`;
  results are keyed by the canonical query signature (target, dimensions,
  measures, filters, ordering, pagination, grain, tenant scope, and cache
  scope), so different queries never share entries and tenant-scoped datasets
  are partitioned per tenant. Per-call controls via `ExecutionContext.cache`
  (`{ ttlMs }` to opt in, `false` to bypass, `mode: 'refresh'` to force a
  fresh execution and re-store). Errors are never cached, concurrent identical
  queries share one execution — including against async stores — and hits
  carry `meta.cache = { hit, ageMs, stale? }`.

  Custom stores (e.g. Redis) degrade gracefully: a failed read is treated as
  a miss and a failed write is dropped, so a store outage means "no caching",
  never failed queries. `cache.scope` partitions entries when the same query
  can run against different data sources — client-level for clients sharing
  one store, per-call when overriding the query builder at runtime (unscoped
  builder overrides skip the cache entirely).

  Serve metric and dataset entries with a `cache` value now cache results
  server-side with that TTL (previously the value only emitted `Cache-Control`
  headers, which POST semantic endpoints cannot use). Dataset endpoints now
  execute through the shared `DatasetClient`, so metric and dataset entries
  share one result cache per API.

## 0.6.0

### Minor Changes

- 98ad4b6: Accept schema-typed query builders at semantic entry points without casts.

  `createQueryBuilder<Schema>` results narrow column parameters to literal
  unions, type `execute()` rows concretely, and overload `where`, so they could
  not structurally satisfy `QueryBuilderFactoryLike` — passing the documented
  `createDatasetClient({ queryBuilder: db })` / `createAPI({ queryBuilder: db })`
  pattern failed to compile for typed-schema users.

  Public acceptance points (`CreateDatasetClientOptions.queryBuilder`,
  `SemanticExecutionRuntime.builderFactory`, serve's `ServeConfig.queryBuilder`)
  now take the new `QueryBuilderFactoryInput`, which admits both protocol-shaped
  and schema-typed builders. The strict `QueryBuilderFactoryLike` remains the
  internal call contract; the exported `toQueryBuilderFactory` adapter converts
  between them.

## 0.5.0

### Minor Changes

- d7259f0: Tighten semantic API type inference, add projection-aware dataset and metric result
  types, preserve projected rows through React analytics hooks, and add static manifest
  generation for Next.js clients.

  BREAKING (types only, no runtime change): dataset and metric result rows are now
  projection-typed. `DatasetQueryResultFor` / `MetricResultFor` rows — including the
  `output` types produced by `InferApiType` / `InferAPIType` and the result of
  `createDatasetClient().execute()` — no longer expose dimension keys or `period`
  unless the query selects them via `dimensions` / `by`. Code that read dimension
  fields off default (non-projected) result types must now pass the projection in
  the query it executes.

## 0.4.0

### Minor Changes

- 12ee5e6: Add a stable, hashable semantic contract export.

  `@hypequery/datasets`:

  - Add `serializeSemanticContract`, `contractToStableJson`, `hashContract`, and `SEMANTIC_CONTRACT_VERSION`. The contract is a deterministic, sorted projection of the dataset catalog (dimensions, measures, metrics, filters, relationships, tenant/time policy, limits) with a version marker and SHA-256 content hash, so logically equal models produce identical JSON and hashes. This is the shared source for snapshots, diffs, CI validation, docs, and codegen.
  - `serializeSemanticContract` accepts `{ includeSql }` (default `true`) to omit raw SQL escape hatches for untrusted consumers.
  - Export the `DatasetCatalogSource` type.
  - Adds a dependency on `@noble/hashes` for the contract content hash, keeping the package isomorphic (no `node:crypto`).

  `@hypequery/serve`:

  - Expose the contract via a `GET /contract` endpoint (configurable through `semanticPaths.contract`) that serializes the registered datasets with their named metrics grouped onto each dataset. Raw SQL is redacted on this public endpoint by default.

## 0.3.0

### Minor Changes

- 236ce16: Add catalog-backed semantic tool generation and harden SQL exposure across MCP and generated tools.

  `@hypequery/datasets`:

  - Add `generateDatasetTools` with `catalog`, `per-dataset`, and `per-metric` modes, plus `toOpenAITools`, `toAISDKTools`, and `toMcpTools` adapters. Generated tools validate agent inputs against catalog metadata and redact SQL from results by default.
  - Expand the dataset catalog with default filter operators, filter value types, supported time grains, tenant requirement, orderable fields, max result limit, and measure filter counts.
  - Export `SEMANTIC_FILTER_OPERATORS` and `SUPPORTED_TIME_GRAINS` and use the shared operator list across packages.

  `@hypequery/serve`:

  - Build semantic input schemas and endpoint descriptions from catalog metadata, including supported grains, filters, relationships, and tenant scoping.

  `@hypequery/mcp`:

  - Distinguish measures from named metrics in dataset listing and introspection (`metricCount` no longer falls back to the measure count).
  - Add an `includeSql` server option (default `false`) so `get_dataset_schema`, `query_dataset`, and `query_metric` no longer expose generated SQL to agents unless explicitly enabled for trusted debugging.

## 0.2.1

### Patch Changes

- e6734be: Add dataset catalog metadata for measures, filters, relationships, limits, and attached named metrics. Update MCP dataset introspection and dataset querying metadata to distinguish measures from named metrics.

  Breaking MCP change: `query_dataset` now accepts `measures` only. The previous `metrics` argument for dataset queries has been removed so named metrics remain reserved for `query_metric`.

## 0.2.0

### Minor Changes

- 75349dd: Introduce the unified semantic dataset client and execution architecture.

  `createDatasetClient` now executes both datasets and metrics through either the
  query-builder protocol or a database-specific semantic backend. The package
  adds neutral semantic plans, an in-memory backend, dataset query execution,
  derived-metric validation, and a public internal protocol export for adapters.

  Query validation now covers dataset limits, field/operator compatibility,
  derived metric grouping, pagination input, and supported time grains. Runtime
  tenant predicates are injected consistently, and attempts to override enforced
  tenant filters are rejected.

- 69b67c0: Add offset pagination with reliable `hasMore` and infinite-query hooks.

  Metric and dataset queries that specify a `limit` now return
  `meta.pagination = { limit, offset, hasMore }`. `hasMore` is exact: the executor
  over-fetches one row (`LIMIT n + 1`) and trims it, so no separate count query is
  needed. The extra field is included in the serve endpoints' OpenAPI response
  schema (surfaced when meta is requested via `x-include-meta`).

  `@hypequery/react` adds `useInfiniteQuery` (and `useInfiniteMetric` /
  `useInfiniteDataset` on `createAnalyticsHooks`) built on TanStack Query's infinite
  query. They advance the offset using `meta.pagination`, automatically requesting
  meta, so paginating a dataset is just `fetchNextPage()` until `hasNextPage` is
  false.

  Metric endpoints now treat the page-size `limit` like dataset endpoints: a
  configurable `maxLimit` on the metric entry (defaulting to the dataset's
  `limits.maxResultSize`, else 1000), with over-limit requests **clamped** rather
  than rejected, and a default cap applied so a metric query is never unbounded.

- 2f3c293: Thread dataset field types through the generated API type for typed React hooks.

  `@hypequery/datasets` now exports typed query/result helpers
  (`DatasetQueryFor`, `DatasetRow`, `DatasetQueryResultFor`, and the
  `DatasetDimensionNames`/`DatasetMeasureNames`/`DatasetOrderableNames` name
  helpers, plus the metric equivalents).

  `@hypequery/serve`'s `SemanticDatasetEndpointMap` now specializes each dataset
  endpoint to its concrete instance, so `InferAPIType` carries field-level types.
  With `@hypequery/react`, `useDataset(name, input)` gets autocomplete and
  type-checking for `dimensions`/`measures`/`orderBy`, and result rows are typed
  by the dataset's dimensions and measures.

  Metric endpoints remain on the loose `MetricQuery`/`MetricResult` types for now:
  `MetricRef` does not preserve its dataset's concrete dimension keys, so
  field-level metric typing requires threading the dataset generics through
  `MetricRef` — tracked as a follow-up.

- 278924e: Carry a metric's dataset type through `MetricRef` for field-level metric hooks.

  `MetricRef` / `GrainedMetricRef` / `MetricHandle` (and `BaseMetricRef` /
  `DerivedMetricRef`) gain an optional `TDataset` type parameter that defaults to
  the previous wide instance, so existing usages are unchanged. `DatasetInstance.metric()`
  now returns a ref carrying its dataset's concrete dimension/measure types.

  `@hypequery/serve`'s `SemanticMetricEndpointMap` uses this to specialize each
  metric endpoint, so via `@hypequery/react` `useMetric(name, input)` gets
  autocomplete and type-checking for `dimensions`/`orderBy`, and result rows are
  typed by the dataset's dimensions plus the metric's value column. This completes
  the typed-hooks work started for datasets; metric endpoints degrade gracefully to
  loose `string` fields when a ref has been widened.

### Patch Changes

- ad42b98: Fix three semantic-layer deviations surfaced by manual testing.

  - **SQL-backed measures now carry through metrics.** A metric built from a
    measure with a `sql` override (e.g. `measure.sum('amount', { sql: 'amount * 1.2' })`)
    previously dropped the override on the query-builder path, emitting a plain
    `SUM(amount)`. The override is now threaded through `AggregationSpec`, so the
    metric compiles to `SUM(amount * 1.2)` like the dataset path already did. The
    semantic (non-SQL) backend rejects such metrics with a clear error instead of
    silently ignoring the expression.
  - **Unsupported time grains are rejected.** `by: 'hour'` (or any grain outside
    `day | week | month | quarter | year`) now fails validation with
    `Unsupported time grain "hour"` instead of emitting `undefined(created_at)`.
    The planner also throws defensively if it ever receives an unknown grain.
  - **`quoteSQLIdentifier` uses ClickHouse backtick quoting** (`` `col` ``) rather
    than ANSI double quotes, escaping embedded backticks by doubling them.
