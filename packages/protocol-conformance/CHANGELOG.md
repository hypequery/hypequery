# @hypequery/protocol-conformance

## 0.19.1

### Patch Changes

- 164dcf0: Link to the hypequery homepage from each package README.
- Updated dependencies [164dcf0]
  - @hypequery/protocol@0.32.1

## 0.19.0

### Minor Changes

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

- 40c857c: The RFC 0033 cases that need an RFC 0028 SQL source move from `field-sql-v1` into a new `sql-source-row-scope-v1` family: a SQL source's alias as a field-SQL qualifier, and the scoped-SQL-source rules. An implementation without SQL sources can now announce `field-sql-v1`, as the Python implementation does. The reference adapter announces both families. An adapter that announces `field-sql-v1` and implements SQL sources should also announce `sql-source-row-scope-v1` to keep the same coverage.

### Patch Changes

- Updated dependencies [34c6c94]
- Updated dependencies [29208f8]
- Updated dependencies [817509a]
  - @hypequery/protocol@0.32.0

## 0.18.2

### Patch Changes

- 027f75e: Two query-scoped calculations compute a measure at a different grain from the result's rows.

  - `total` (RFC 0026): `{ name, total: { measure, of? } }` puts the measure at the coarser grain `of` on every row. For example, a product's total units go on each of its SKU × location rows. Leave out `of` for the grand total. It accepts what `share` accepts and is computed the same way, without the division. A `sum` or `count` total is a window sum. Any other aggregation is re-aggregated from source rows and joined back, so it is exact.
  - `nested` (RFC 0032, Proposed): `{ name, nested: { measure, grain, then } }` evaluates `measure` per group of the query's dimensions plus `grain`, then aggregates those values per group of the query's dimensions with `then` (`sum`, `avg`, `min` or `max`). For example, `nested: { measure: 'units', grain: ['product'], then: 'avg' }` by region is the average units per product in each region. The measure may be any visible published measure, or an earlier `filter` or `formula` output. Window and shift measures are refused. The grain may name any dimension the caller may group by, local or one hop. The inner stage applies the query's filters, segments, tenant scope and `other` bucketing. The query's dimensions plus the grain stay within `maxDimensions`.

  Both outputs are `number` columns, reported in `meta.calculations` with kind `total` or `nested`. They can be used in `having` and `orderBy`, but they are not inputs to other calculations. A non-additive `total` and every `nested` calculation need ClickHouse. Other dialects refuse them by name, and the portable executor reports them as `unsupported-capability`. The deployment data plane checks a nested grain against what the caller may group by (RFC 0019). The MCP `query_dataset` schema advertises both kinds, and the local MCP server counts a nested calculation's dimensions plus grain against its `maxDimensions`.

  With `fill: true`, an empty period's `total` and `nested` values are `null`, whatever the server's `join_use_nulls` setting. A `count` total whose `of` keeps `period` is re-aggregated and joined over a filled series, because the series counts an empty period as `0`; like a non-additive total, it needs ClickHouse.

  Fixed: a query with more than one non-additive `share` failed on ClickHouse with `Unknown expression identifier`. This included one grouped share plus a grand-total share. Joined denominator keys are now renamed, so the outer stage can read every column.

  Consumer-breaking: `ProtocolQueryCalculation`, `ProtocolCalculationKind` and `PROTOCOL_CALCULATION_KINDS` gain `total` and `nested`. `ProtocolCalculationColumn.kind` (and datasets' `DatasetCalculationColumn.kind`) may now be `total` or `nested`, and the result validator accepts both. Migration: handle the two new kinds in any exhaustive `switch` over calculation kinds. A consumer that validates results with an older `@hypequery/protocol` refuses results that carry the new kinds, so upgrade it before requesting them.

- Updated dependencies [ca72e94]
- Updated dependencies [027f75e]
  - @hypequery/protocol@0.31.0

## 0.18.1

### Patch Changes

- Updated dependencies [7bad2d0]
  - @hypequery/protocol@0.30.0

## 0.18.0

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

### Patch Changes

- a1408f9: Run `and` / `or` / `not` query filters end to end (RFC 0029). `DatasetQuery.filters` and `MetricQuery.filters` accept `{ and }`, `{ or }` and `{ not }` groups beside flat comparisons, and a flat list keeps its SQL. Each comparison is checked against the filter's allowlist with its effective operator after `not` is pushed down, and `maxFilters` counts comparisons. The portable executor runs RFC 0003 `logical` filters instead of refusing them, and the deployment data plane validates every leaf. `@hypequery/clickhouse` now renders the `notLike` operator as `NOT LIKE` instead of throwing.
- b7a8b87: Relative date ranges and filled series (RFC 0029).

  - `inDateRange` filters a time axis by a relative range: `today`, `yesterday`, `this|last week|month|quarter|year`, `last N days|weeks|…`, `month|quarter|year to date`. The dataset client resolves it once per query, in the query timezone, to a half-open `gte`/`lt` range. `last N` excludes the current period and `this` includes it. `createDatasetClient({ now })` and `createPortableSemanticExecutor({ now })` pin the clock. The protocol accepts the operator only in semantic-query filters.
  - `fill: true` on a `by` query returns every period of its bounded time range, using the window-measure series (count measures 0, others null). It is refused without a top-level range, without `by`, and with `having`.
  - The deployment data plane checks both against the contract (`inDateRange` only on the time field, with `gte`/`lt` allowed; `fill` needs one top-level bounded range). It also refuses window and shift queries without that range as `input-invalid`. Cache preimages refuse relative ranges and `fill: true`.

- d524117: Publish and select alternate time keys (RFC 0029). A dataset's `timeKeys` no longer disappear without a word at publish time: they become contract 3 `alternateTimeFields`, which makes such a deployment contract 3 under the lowest-version rule, and rehydrate back to `timeKeys`. Portable semantic queries (dataset and metric) gain `timeKey`. The deployment data plane checks it against `timeField` and the visible alternates, and puts `inDateRange`, `fill` and window/shift ranges on the selected axis. Visibility projections drop hidden alternates. Cache preimages refuse a query that names a `timeKey`.
- Updated dependencies [4293abd]
- Updated dependencies [ed06db9]
- Updated dependencies [2a14baa]
- Updated dependencies [b7a8b87]
- Updated dependencies [d524117]
- Updated dependencies [b1cd3ce]
  - @hypequery/protocol@0.29.0

## 0.17.5

### Patch Changes

- Updated dependencies [60eb711]
  - @hypequery/protocol@0.28.0

## 0.17.4

### Patch Changes

- 6137822: Add the `business-context-v1` fixture family: accepted business context documents with their canonical bytes and identities, and rejected ones with their error codes. The TypeScript reference adapter runs it. A case may carry `limits` that tighten the v1 ceilings.

## 0.17.3

### Patch Changes

- Updated dependencies [8a03109]
  - @hypequery/protocol@0.27.0

## 0.17.2

### Patch Changes

- Updated dependencies [33dfaf4]
  - @hypequery/protocol@0.26.0

## 0.17.1

### Patch Changes

- Updated dependencies [d8829e6]
  - @hypequery/protocol@0.25.0

## 0.17.0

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

## 0.16.2

### Patch Changes

- Updated dependencies [5c6c96c]
  - @hypequery/protocol@0.23.0

## 0.16.1

### Patch Changes

- Updated dependencies [ffc2610]
  - @hypequery/protocol@0.22.0

## 0.16.0

### Minor Changes

- 9d97163: Add semantic client contract v1 validation, canonical identities and strict HTTP/MCP query validation. Compile typed endpoint/tool schemas from public descriptors and test Python/TypeScript with the required shared conformance family. Existing catalog schemas keep their defaults.

### Patch Changes

- Updated dependencies [9d97163]
- Updated dependencies [e0f9c6e]
- Updated dependencies [cbf8691]
- Updated dependencies [e32fa97]
  - @hypequery/protocol@0.21.0

## 0.15.2

### Patch Changes

- Updated dependencies [d1e4194]
  - @hypequery/protocol@0.20.0

## 0.15.1

### Patch Changes

- Updated dependencies [489a658]
  - @hypequery/protocol@0.19.0

## 0.15.0

### Minor Changes

- a8e502e: Accept RFC 0011 (query event 1 and query diagnostics 1), and align the reference validators with the accepted text.

  `@hypequery/protocol`:

  - `validateProtocolQueryEvent` and `validateProtocolQueryDiagnostics` check `kind` and `version` before the field set. A newer record that adds fields now reports `INVALID_VERSION`, not `UNKNOWN_FIELD`, so a consumer can skip it.
  - `occurredAt` must be a real calendar instant with zero or three fractional digits. `2026-02-30`, `24:00`, and `.5` are rejected.
  - Free-text fields reject unpaired surrogates. `debugQuery` may contain tab, line feed, and carriage return, because the compiler's debug form spans lines.

  `@hypequery/protocol-conformance`:

  - `query-events-v1` and `query-diagnostics-v1` gain cases for validation order, versions with added fields, calendar and precision limits, exact byte boundaries, attempts, runtime identity format, and unpaired surrogates.

### Patch Changes

- Updated dependencies [a8e502e]
  - @hypequery/protocol@0.18.0

## 0.14.0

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

### Patch Changes

- Updated dependencies [cc877bc]
  - @hypequery/protocol@0.17.0

## 0.13.0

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

### Patch Changes

- Updated dependencies [74f4843]
- Updated dependencies [5d798f4]
- Updated dependencies [1ddd78b]
- Updated dependencies [2ddef5b]
  - @hypequery/protocol@0.16.0

## 0.12.0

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

- Updated dependencies [827d32c]
- Updated dependencies [8dcaf88]
- Updated dependencies [9c5275b]
- Updated dependencies [384b808]
- Updated dependencies [83d601f]
- Updated dependencies [39ef77a]
  - @hypequery/protocol@0.15.0

## 0.11.2

### Patch Changes

- Updated dependencies [3eeebb2]
- Updated dependencies [623136a]
  - @hypequery/protocol@0.14.0

## 0.11.1

### Patch Changes

- Updated dependencies [f639bd4]
- Updated dependencies [0ba2fa6]
  - @hypequery/protocol@0.13.0

## 0.11.0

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

### Patch Changes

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

- Updated dependencies [abd39a9]
- Updated dependencies [969bea6]
- Updated dependencies [7a1a5c6]
  - @hypequery/protocol@0.12.0

## 0.10.4

### Patch Changes

- f8ea8a9: Add exact adapter-family assertions for release-grade conformance gates.

## 0.10.3

### Patch Changes

- 754c304: Add exact adapter-family assertions for release-grade conformance gates.

## 0.10.2

### Patch Changes

- 1727a8b: Add deterministic portable-identifier fuzz seeds to the shared conformance corpus.

## 0.10.1

### Patch Changes

- e341d94: Expand the tagged-values-v1 fixture snapshot to cover every RFC 8785 Appendix B number.

## 0.10.0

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

### Patch Changes

- Updated dependencies [920878a]
- Updated dependencies [643abff]
  - @hypequery/protocol@0.11.0

## 0.9.2

### Patch Changes

- e370da0: Refresh every npm package page with a concise README and complete HypeQuery homepage and repository metadata.
- Updated dependencies [e370da0]
  - @hypequery/protocol@0.10.2

## 0.9.1

### Patch Changes

- Updated dependencies [24e0bd5]
  - @hypequery/protocol@0.10.0
