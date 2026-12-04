# RFC 0034: Multi-stage measures

- Status: Proposed
- Version: none (two new measure kinds in deployment contract 3)
- Extends: RFC 0006 (deployment contract), RFC 0015 (deployment contract 3),
  RFC 0019 (field visibility), RFC 0030 (contract 3 feature registry)
- Builds on: RFC 0026 (`total`), RFC 0032 (`nested`)

## Summary

A dataset can declare a measure that is computed in grouped stages:

```json
{ "name": "peakSkuUnits",   "kind": "nested", "measure": "units",        "grain": ["sku"],     "then": "max" }
{ "name": "avgProductPeak", "kind": "nested", "measure": "peakSkuUnits", "grain": ["product"], "then": "avg" }
{ "name": "productUnits",   "kind": "total",  "measure": "units",        "keep": ["product"] }
```

A **nested** measure evaluates another measure per the query's grouping plus
its `grain`, then reduces those values to the query's grouping with `then`. A
**total** measure evaluates another measure at the part of the query's
grouping it keeps, and repeats that value on every row. Together they are
**multi-stage measures**. One may read another, so "sum per SKU, then max per
product, then average by region" is two measures by name.

They are the model-level form of RFC 0032's `nested` and RFC 0026's `total`
query calculations. Every surface (dashboards, chat, MCP, the API) then gets
one governed number by name instead of rebuilding it per query.

## Motivation

Today a two-stage value exists only as a query calculation. Each dashboard
tile, chat answer and agent rebuilds it, under no name. Two dashboards can
disagree, the value can't be reviewed or governed like a measure, and chains
are impossible, because a `nested` output can't be the input of another
calculation (RFC 0032).

hypequery Cloud's decision 0032 has already removed "Per group" from dashboard
tiles: two-stage values belong in the model. Cube's model-level `multi_stage`
measures are the reference, chaining in particular.

## Measure kinds

Two kinds, not one kind with modes:

| | `nested` | `total` |
| --- | --- | --- |
| Value at a grouping X | its input at X plus `grain` (and a `timeGrain` bucket), reduced to X with `then` | its input at the part of X it keeps, repeated on every X row |
| Fields | `grain`, `timeGrain`, `fillTimeGrain`, `then` | exactly one of `keep`, `exclude` |
| Groups finer or coarser than the query | finer | coarser |
| Cube | `add_group_by` / `grain.include` with `type` | `group_by` / `grain.keep_only`, `reduce_by` / `grain.exclude` |
| Query calculation it corresponds to | `nested` (RFC 0032) | `total` (RFC 0026) |

Their fields don't overlap, they mean opposite things, and each maps one to
one onto an existing calculation kind. A catalog that says `kind: "nested"`
already tells an agent the number is a reduction of per-group values.

### Contract records (amends RFC 0006 and RFC 0015)

A contract 3 dataset's `measures` may contain:

```json
{
  "kind": "nested",
  "name": "avgDailyUnits",
  "measure": "units",
  "grain": [],
  "timeGrain": "day",
  "fillTimeGrain": true,
  "then": "avg",
  "label": "Average daily units"
}
```

| Field | Rule |
| --- | --- |
| `kind` | `"nested"` |
| `measure` | A measure of the same dataset: base, derived, nested or total. It may not be, or depend on, a window or shift measure. Relationship measures are not inputs. |
| `grain` | Distinct local dimension names, at most 8. Each is a groupable dimension that is not the time field, an alternate time field, or a dimension reading either column. May be empty only beside `timeGrain`. |
| `timeGrain` | Optional. An extension 2 grain: the first stage also groups by the time field truncated to it, in the query's time zone. Needs `timeField`. |
| `fillTimeGrain` | Optional, `true` only. Needs `timeGrain` and a `sum` or `count` base measure as `measure`. |
| `then` | `sum`, `avg`, `min` or `max`. |
| `approximate` | Present, and `true`, exactly when `measure` is approximate at any depth. |
| `label`, `description`, semantic metadata | As for every measure. |

```json
{ "kind": "total", "name": "unitsAllSkus", "measure": "units", "exclude": ["sku"] }
```

| Field | Rule |
| --- | --- |
| `kind` | `"total"` |
| `measure` | As for `nested`. |
| `keep` | The query dimensions the total keeps. Distinct local groupable dimensions, at most 8, never a time axis. `[]` is the grand total. |
| `exclude` | The query dimensions it drops. Same rules, and non-empty. |
| | Exactly one of `keep` and `exclude`. |
| `removeFilters` | Optional, `true` only. The caller's filters on the dimensions the total drops don't narrow it (see Filters). |
| `approximate`, `label`, `description`, semantic metadata | As for `nested`. |

A derived measure's `uses` may name a nested or total measure.

### Chaining, depth and cycles

A multi-stage measure may read another one, directly or through a derived
measure. That is the point of the feature:

```ts
units: measure.sum('units'),
peakSkuUnits: measure.nested('units', { grain: ['sku'], then: 'max' }),
avgProductPeak: measure.nested('peakSkuUnits', { grain: ['product'], then: 'avg' }),
```

- **Depth.** At most 3 multi-stage measures on any dependency path, derived
  measures in between not counted. A query-level `nested` or `total`
  calculation may add one more stage.
- **Cycles.** This is the first contract measure graph deeper than one level
  (a derived measure still reads only base, time, nested or total measures).
  Validators MUST reject a cycle through `measure` and `uses`, including a
  measure that reads itself.

### Validation

Contract validation uses existing codes at the offending field:

| Failure | Code |
| --- | --- |
| Unknown `measure`; a window or shift input, or a derived one that depends on one; a cycle | `HQ_DEPLOYMENT_INVALID_REFERENCE` at `.measure` |
| Unknown, non-groupable or time-axis dimension in `grain`, `keep`, `exclude` | `HQ_DEPLOYMENT_INVALID_REFERENCE` at the entry |
| A qualified (`relationship.field`) name | `HQ_DEPLOYMENT_INVALID_IDENTIFIER` at the entry |
| `timeGrain` on a dataset without `timeField` | `HQ_DEPLOYMENT_INVALID_REFERENCE` at `.timeGrain` |
| Duplicate names; empty `grain` without `timeGrain`; empty `exclude`; both or neither of `keep` and `exclude`; bad `then` or `timeGrain`; `fillTimeGrain` not `true`, without `timeGrain`, or over a non-additive input; `removeFilters` not `true`; depth over 3; a wrong `approximate` marker | `HQ_DEPLOYMENT_INVALID_VALUE` |
| More than 8 names | `HQ_DEPLOYMENT_TOO_MANY_ITEMS` |
| A member of the other kind (`keep` on a nested measure) or unknown | `HQ_DEPLOYMENT_UNKNOWN_FIELD` |

`dataset()` runs the same rules when the model is defined and names the
measure and the reason, for example `nested measure "n" grain names time key "day";
use timeGrain to group by a time bucket.`

### Version

Contract 2 has no such kinds. Under the lowest-version rule a dataset that
declares one is contract 3. RFC 0030's registry gains, after
`alternateTimeFields`:

| Feature | Contract evidence | Message wording |
| --- | --- | --- |
| `nestedMeasures` | a measure with `kind: "nested"` | nested measures |
| `totalMeasures` | a measure with `kind: "total"` | total measures |

This adds the kinds to contract 3 in place, as RFC 0029 added
`alternateTimeFields` and RFC 0031 adds snapshot measures. RFC 0032 expected a
contract 4. A new version would make every target advertise it and every
consumer adopt it for two kinds, while contract 4 is still reserved for RFC
0017's fan-out fields. The cost of staying on 3: a contract 3 target that
predates this RFC refuses the deployment at intake (its closed measure
validator rejects the unknown `kind`), after upload rather than before. It
never returns a wrong number.

## Semantics

Let a query group by D: its dimensions, plus `period` when `by` is present.
Every stage reads the same rows the query reads (see Security), except that a
total with `removeFilters` reads them without some of the caller's filters
(see Filters). Then:

- **Base measure at X**: the aggregate over each group of X.
- **Nested measure at X**: evaluate `measure` at X ∪ `grain` (∪ the
  `timeGrain` bucket), then aggregate those values per X group with `then`.
  SQL NULL semantics apply: NULLs are skipped, and an all-NULL group is NULL.
- **Total measure at X**: evaluate `measure` at K, the keys of X it keeps, and
  join that value onto every X group, matching NULL keys. With `keep`, K is X
  ∩ `keep`; with `exclude`, X minus `exclude`. Time keys (`period`, a
  `timeGrain` bucket) are always kept.
- **Derived measure at X**: each input at X, then the formula.

A query selecting a multi-stage measure evaluates it at D. A measure that
another reads is evaluated at the grouping its reader asks for, so chains
compose.

### Worked example

Rows of one tenant (region, product, sku, units): EU P1 S1 10, EU P1 S2 30,
EU P2 S3 20, US P1 S1 5, US P2 S3 15, US P2 S4 25.

| Query | `peakSkuUnits` | `avgProductPeak` | `productUnits` |
| --- | --- | --- | --- |
| by region | EU 30, US 25 | EU 25, US 15 | refused: the query doesn't group by product |
| no dimensions | 35 (S3: 20 + 15) | 32.5 (P1 30, P2 35) | refused |
| by product | P1 30, P2 35 | P1 30, P2 35 (grain already grouped) | P1 45, P2 60 |
| by region, product | per region × product | equals `peakSkuUnits` | each product's units on its rows in every region |

### Against the query's dimensions

- **The grain is already grouped.** A grain inside D leaves one inner group
  per row, so a nested measure equals its input for every `then`. A tile stays
  valid as its dimensions change.
- **No dimensions.** One row: the reduction over every grain group.
- **`keep` names a dimension D lacks.** The query is refused with
  `input-invalid`, naming the measure and the missing dimension. Without it,
  `productUnits` read by region would be the grand total under a name that
  says "per product", which is a different number. `keep: []` is the grand
  total on every row. The rule applies at every stage, so a nested measure
  whose `grain` adds the kept dimension can read the total (`avg` over
  products of `productUnits` is valid with no dimensions). Malloy's `all()`
  has the same rule: its kept dimensions must be in the query's `group_by`.
- **`exclude` names a dimension D lacks.** Nothing is dropped and the total
  equals its input. That is still the number its name describes ("units
  across all SKUs"), so it is allowed.
- **A nested measure's grain inside D** is the first bullet: the value is
  still "the reduction over the grain groups in this row", one group, so it
  is allowed.
- **`by`.** `period` is part of D, so each period's value is computed from that
  period's rows, and a total is per period. A `timeGrain` finer than `by` is
  bucketed within each period. Two cases are refused with `input-invalid`
  rather than given a different meaning:
  - A `timeGrain` coarser than `by` (`timeGrain: "day"` with `by: "hour"`).
    Each hour would hold part of a day, so "average daily revenue" would
    return hourly revenue.
  - A `week` bucket inside a `month`, `quarter` or `year`, which it never
    fits in whole.
- **Time zone.** `timeGrain` buckets are cut in the query's time zone, as
  `by` buckets are, so "average daily revenue" in Europe/Madrid averages
  Madrid days. That is the same rule every time bucket follows. It doesn't
  change the measure's meaning, only where days begin. A model-level time
  zone pin is open question 9.
- **Relationship dimensions in D** group every stage like any dimension.
  `keep` and `exclude` name local dimensions only, so a `keep` total drops a
  qualified one (`keep: []` is still the grand total) and an `exclude` total
  keeps it.

### Filters (`removeFilters`)

By default every stage reads the rows the caller's filters select, so a total
is "of what the filters select", as RFC 0026's `total` is. That is the wrong
default for a modelled share: `units / allRegionsUnits` would read 100% the
moment a dashboard filters `region = EU`. Being independent of such filters is
the main reason to model a total. Tableau's `FIXED`, Power BI's `REMOVEFILTERS`
and `ALLEXCEPT`, and Cube's multi-stage `filter: { exclude }` all exist for
it.

A total with `removeFilters: true` ignores the caller's filters on the
dimensions it drops: every dimension but `keep`, or the `exclude` list.

```ts
allRegionsUnits: measure.total('units', { exclude: ['region'], removeFilters: true }),
regionShare: measure.derived({ uses: { units: 'units', all: 'allRegionsUnits' }, formula: ... }),
```

With `filters: [region = EU, product = P1]`:
- `allRegionsUnits` ignores the region filter and keeps the product filter;
- a `keep: ["product"]` total with `removeFilters` keeps the product filter
  and ignores every other one, as `ALLEXCEPT(product)` does.

Rules:
- Only the caller's `filters` are removed. The tenant predicate, row
  policies, enforced constraints (RFC 0019), segments and resolved row sources
  always apply, so `removeFilters` can never widen what a caller may read.
- A filter on the time field is never removed. The period is always kept, and
  windows and series need their range.
- A top-level filter, or a top-level `and`/`or`/`not` group, is removed only
  when every comparison in it reads a dropped dimension. A group mixing
  dropped and kept fields stays whole, because removing part of an `or` would
  widen it.
- A filter named by a declared filter reads that filter's field. A
  relationship field is dropped by a `keep` total, and kept by an `exclude`
  total, as the dimension itself is.
- The rows each result row comes from are unchanged: the total's value is
  joined onto the filtered groups. A filtered query by region shows only the
  EU row, with the all-regions total on it.

### Empty time buckets (`fillTimeGrain`)

Without `fillTimeGrain`, a `timeGrain` reduces over the buckets that have
rows: "average daily revenue" is the average over days with sales, and needs
no time range.

With `fillTimeGrain: true`, every bucket of the range counts, and an empty one
is 0. "Average daily revenue per month" divides January by 31 and February by
28. Per X group, n is the number of `timeGrain` buckets that intersect the
query's range narrowed to the group's period, times the number of grain groups
present:

| `then` | Value |
| --- | --- |
| `sum` | the sum (zeros add nothing) |
| `avg` | the sum divided by n |
| `min` | the minimum, or 0 when fewer than n buckets have rows |
| `max` | the maximum, or 0 when fewer than n buckets have rows |

A query selecting one needs exactly one bounded range on the time field, as
window measures do (RFC 0015), and is refused with `input-invalid` without
one. It is limited to `sum` and `count` inputs, the ones whose empty bucket is
0.

Two caveats:
- **Grain groups come from the rows.** With a `grain`, the groups counted are
  the ones that have rows in the group's range. A SKU with no sales at all in
  the range is not in the denominator, because nothing in the dataset says it
  exists. A calendar of entities would need a dimension table (open question
  10).
- **Partial edge buckets count whole.** A range that starts or ends inside a
  bucket counts that bucket as a full one. Align the range to the `timeGrain`
  (whole days for `day`), as dashboards' relative date ranges already are.

### `having`, `orderBy`, `limit`, `other`

- `having`, `orderBy` and `limitBy` treat the measure like any selected
  measure. They apply to result rows and never filter a stage.
- `limit` and `offset` apply after every stage. A value is of everything the
  filters select, never of the page.
- `other` (RFC 0026) buckets a selected dimension in D. A `grain` that names
  the bucketed dimension groups by the bucketed value in every stage, so the
  "Other" row is one group. Model-level and query-level `nested` (RFC 0032)
  agree: when chat moves a question from a calculation to a measure, the Other
  row's value doesn't change. Reading the raw values instead (the Other row
  reducing over each remaining country) was considered and rejected. It would
  change query-level `nested`, which has shipped, and RFC 0026 already treats
  the remainder as one member for every measure in the row. `other` may not
  rank by a multi-stage measure in this version.
- A filled series (RFC 0029 `fill`) reports a multi-stage measure as NULL in a
  bucket without rows, never 0.

### With query calculations (RFC 0026, RFC 0032)

A multi-stage measure is a column of the grouped result, computed before the
calculation stage, so calculations read it like any measure:

| Calculation | Reads a multi-stage measure? |
| --- | --- |
| `formula`, `rank` | Yes. |
| `share`, `total` | Yes. Always re-aggregated at the coarser grain and joined, never summed from rows. |
| `nested` | Yes. It adds one stage beyond the depth limit. |
| `shift`, `compare` | Yes. Every stage is re-evaluated over the earlier period's rows. |
| `window` (`trailing`, `toDate`) | Yes. Every stage is re-evaluated over each window's rows: a trailing 3-month "average product peak" groups the three months' rows per product and SKU. |
| `window` (`cumulative`) | No: a running window has no bounded start to re-evaluate over. |
| `filter` | No: it filters a base measure. Put the filter on the base measure the chain reads. |

Model-level window, shift and snapshot measures still wrap a base measure in
the contract (RFC 0015, RFC 0031), so they can't wrap a multi-stage measure.
Use the query calculations above.

### Additivity

A multi-stage measure is never treated as additive, whatever its `then`. A
`sum` over an additive input equals the input itself at D, so it adds nothing,
and over a non-additive input (a sum of per-product distinct customers counts
a customer once per product) it is not the input's value at a coarser grain.
Every consumer that needs a coarser value (`share`, `total`, a joined
denominator) re-evaluates the measure at that grain.

## Security

The S-12 finding (RFC 0033) is that a predicate applied only to the outer read
does not protect a read nested inside it. Multi-stage measures are built so
that no stage can read a row outside the caller's scope:

1. **One scoped population.** The source table is named once in the SQL, in
   a CTE that applies the tenant predicate, row policies (RFC 0020), enforced
   constraints (RFC 0019), the query's filters and segments, and resolved row
   sources (RFC 0021). It is built by the same function the time-series
   planner uses. A total with `removeFilters` adds a second CTE built the same
   way, with only the caller's filters it ignores left out.
2. **Stages read stages.** Every stage reads a scoped CTE or another stage's
   output, and no stage names the source table. A test pins that the planned
   SQL names the table once. This is a property of the SQL text, which is
   what matters for scope. It is not a property of execution: ClickHouse
   inlines CTEs, so the scoped CTE is scanned once per stage that reads it
   (each base stage and each grouping), not once per statement.
3. **Constraints apply to every stage.** A caller filter and an identical
   enforced constraint select the same rows in every stage, except under
   `removeFilters`, which ignores the filter but never the constraint. A query
   that reads a `removeFilters` total and carries enforced constraints
   therefore derives no RFC 0013 cache key and runs uncached. RFC 0031
   applies the same rule to snapshot measures. Every other multi-stage query
   keys as today.
4. **Visibility (amends RFC 0019).** A nested or total measure is visible only
   when its input is visible and every dimension it names (`grain`, `keep`,
   `exclude`) is a visible local dimension, and, with a `timeGrain`, the time
   field is visible. A stage grouped by a hidden dimension would reveal
   per-value results for it (its `max` is the largest group). Hidden, the
   measure fails exactly as an unknown one, and catalogs omit it. Measures
   that read it are hidden in turn, by RFC 0019's existing input rule.

An execution test runs every kind under two tenants and checks each against
brute-force SQL over the caller's tenant only.

## Catalog

Local catalogs, the agent-safe projection and MCP's `get_dataset_schema` list
them as measures with their kind and grouping:

```json
{ "name": "avgProductPeak", "kind": "nested", "measure": "peakSkuUnits", "grain": ["product"], "then": "avg" }
{ "name": "unitsAllSkus", "kind": "total", "measure": "units", "exclude": ["sku"] }
```

`timeGrain` and `fillTimeGrain` appear when set, and `approximate` as for any
measure. Neither kind carries `requiresTimeRange`: a filled time grain needs a
range, and a query without one is refused by name. The RFC 0018 client
contract is unchanged: these are measure columns, `wireType: "string"`,
`nullable: true`.

## Planner (non-normative)

One evaluator computes every stage over a CTE of scoped rows. Each stage is a
CTE holding a grouping's key columns and `_hq_value`; a measure at a grouping
is planned once and shared.

```sql
WITH _hq_raw AS (<scoped source: tenant, row policies, constraints, filters, segments>),
     _hq_source AS (SELECT <time>, <dimensions>, <raw grains>, <base inputs> FROM _hq_raw),
     _hq_ms_base0 AS (SELECT _hq_d0, _hq_g0, _hq_g1, toNullable(sum(_hq_v0)) AS _hq_value
                      FROM _hq_source GROUP BY _hq_d0, _hq_g0, _hq_g1),           -- units per region, product, sku
     _hq_ms_nested1 AS (SELECT _hq_d0, _hq_g0, toNullable(maxOrNull(_hq_value)) AS _hq_value
                        FROM _hq_ms_base0 GROUP BY _hq_d0, _hq_g0),               -- peak per region, product
     _hq_ms_nested2 AS (SELECT _hq_d0, toNullable(avgOrNull(_hq_value)) AS _hq_value
                        FROM _hq_ms_nested1 GROUP BY _hq_d0)                      -- average per region
SELECT ... FROM <groups of D> LEFT JOIN _hq_ms_nested2 ON isNotDistinctFrom(...)
```

This is RFC 0032's two-stage plan, generalised to any depth and moved below
the calculation stage. On the time-series planner (shifts, windows, a filled
series), a multi-stage measure is a leaf: the rows each output period reads
(its bucket, its shifted bucket, or its window) are mapped to the period
first, and the same evaluator runs over them grouped by period. That is why
`shift`, `compare`, `trailing` and `toDate` re-evaluate every stage exactly.

Only ClickHouse is supported in this version. Other dialects refuse the
measure by name, and the frozen backend path refuses it as it refuses window
and shift measures. An executor that can't plan a multi-stage measure MUST
refuse with `unsupported-capability` and never fall back to its input.

Query-time refusals (`input-invalid`, naming the measure):
- a total whose `keep` names a dimension the stage doesn't group by;
- a stage grouped by more than `maxDimensions` dimensions;
- a `timeGrain` coarser than the buckets around it;
- a `week` time grain inside a `month`, `quarter` or `year`;
- a filled time grain without one bounded range;
- a cumulative window over one;
- `other` ranking by one.

The checks follow a query's window and shift calculations to the measure they
read.

## Compatibility and hashing

- A contract that declares no multi-stage measure keeps its bytes, version and
  identity.
- A contract that declares one is contract 3, and the record is part of its
  canonical bytes and identity. Changing `grain`, `then`, `keep` or `exclude`
  changes the identity, and so the RFC 0013 cache keys derived from it.
- Older contract 3 consumers (Python before it adopts this RFC, the portable
  executor, contract 3 targets that predate it) refuse the unknown kind
  through the closed record. A new producer talking to an old consumer gets an
  error, never a wrong number.
- Queries select the measures by name, so the semantic invocation is unchanged
  (RFC 0030: query features are gated by invocation version, and this adds
  none).
- `@hypequery/protocol`: `ProtocolDeploymentMeasureV3` gains
  `ProtocolDatasetNestedMeasure` and `ProtocolDatasetTotalMeasure`, and
  `ProtocolContract3Feature` gains two members. Both widen output types, so the
  changeset says so in its `Consumer-breaking:` line.
- `@hypequery/datasets`: `DatasetMeasureDefinition`, the catalog's measure
  `kind`, and `splitDatasetMeasures` widen the same way.

## Authoring

TypeScript:

```ts
measure.nested('units', { grain: ['sku'], then: 'max' })
measure.nested('revenue', { timeGrain: 'day', fillTimeGrain: true, then: 'avg' })
measure.total('units', { keep: ['product'] })
measure.total('units', { exclude: ['sku'] })
```

Python: `nested(measure, grain=(...), time_grain=None, fill_time_grain=False,
then="avg")` and `total(measure, keep=(...))` / `total(measure,
exclude=(...))`, mirroring TypeScript (decision 0023). Python parity is a
follow-up: until then Python's closed contract validator refuses a deployment
that declares one.

## Conformance (RFC 0012)

- Protocol unit tests cover each validation rule above, chains, cycles, depth,
  approximation, the lowest-version rule and visibility.
- An execution corpus against ClickHouse covers every kind, a three-stage
  chain, a grain inside D, NULL grain values, `keep` with nothing to keep,
  `exclude`, derived measures on both sides of a stage, distinct counts per
  group, a time grain, a filled time grain (`avg`, `min`, a grain), filters,
  `having`, ordering and `limit`, `compare`, a trailing window, a filled
  series, `share`, `rank` and a query-level `nested` over one, two tenants,
  and each query-time refusal. Each case is pinned against brute-force SQL.
- A shared fixture family (`multi-stage-measures-v1`, success and rejection
  contracts with identities) is added when Python implements the validator,
  so Python's `--expect-families` gate never runs cases it cannot pass.

## Cloud

hypequery Cloud's decision 0032 depends on this RFC:

- **"Per group" is already gone from tiles** (hypequery-cloud #557, decision
  0032 §3). Until these measures ship, Cloud's tile editor has no way to build
  a two-stage value. A tile that already holds a `nested` or `total` query
  calculation keeps working as a chip, and chat can still write them in
  queries: the query-level kinds are unchanged.
- **Once they ship, Cloud needs two things:** drafts that author them (the
  Data Model editor and the assistant's draft tools, below), and catalog
  exposure, so they appear as measures in the tile editor, chat, MCP and the
  API.
- **Show as and Compare stay on tiles** and work over these measures: Rolling
  (`trailing`), % of total (`share`) and Compare (`compare`) re-evaluate every
  stage. Running (`cumulative`) is refused for them; the tile editor reads the
  catalog `kind` and disables it with that reason.
- **Drafts author them as contract records.** A Cloud-authored draft (no code)
  writes the `nested` and `total` records above directly. The protocol
  validator is the draft validator, and its error paths point at the field to
  fix. Draft tools need `kind`, `measure`, `grain`, `timeGrain`,
  `fillTimeGrain`, `then`, `keep`, `exclude` and `removeFilters`.
- **Shares on dashboards** should read a total with `removeFilters`, so a
  dashboard filter doesn't turn every share into 100%.
- **Intake before producers.** Cloud's intake must accept the kinds before
  code deploys emit them, or a deploy is refused at intake (see Version).
- **Chat and MCP** read the kind and grouping from `get_dataset_schema`, so the
  assistant can say what the number means ("the average, over products, of
  each product's busiest SKU").

## Mapping to other semantic layers

Read on 2026-12-01 from:

- **Cube:** [Measures](https://docs.cube.dev/docs/data-modeling/measures). The
  page shows no version. Multi-stage measures run on Tesseract, on by default
  from v1.7.0. `grain` replaces `add_group_by`, `group_by` and `reduce_by`,
  which remain supported.
- **dbt MetricFlow:** [Metrics overview](https://docs.getdbt.com/docs/build/metrics-overview),
  dbt v1.12 and later.
- **Open Semantic Interchange, now Apache Ossie:**
  [core spec](https://github.com/open-semantic-interchange/OSI/blob/main/core-spec/spec.md)
  and [expression language](https://github.com/open-semantic-interchange/OSI/blob/main/core-spec/expression_language.md),
  0.3.0.dev0 (draft). The latest release is 0.1.1.

"Equivalent" means the same value for the same query, "partial" means close
with a difference noted, and "none" means there is no documented form.

| Core measure kind | Cube | MetricFlow | OSI |
| --- | --- | --- | --- |
| Base (`sum`, `count`, `countDistinct`, ...) | Equivalent: `type: sum`, `count`, `count_distinct`, `avg`, ... | Equivalent: `simple` | Equivalent: a metric `expression` such as `SUM(x)`, with `FILTER (WHERE ...)` for fixed filters |
| Derived (formula over measures) | Equivalent: `type: number` over other measures | Equivalent: `derived`, and `ratio` for a division | Partial: a model-scoped metric may do arithmetic over `AGG(dataset.metric)`; a dataset-scoped metric may not reference another metric |
| Window `trailing` | Equivalent: `rolling_window: { trailing }` | Equivalent: `cumulative` with `window` | None: windows are not specified (`OVER` exists in expressions, but where it is allowed is still open) |
| Window `toDate` | Equivalent: `rolling_window: { type: to_date }` | Equivalent: `cumulative` with `grain_to_date` | None |
| Window `cumulative` | Equivalent: `rolling_window: { trailing: unbounded }` | Equivalent: `cumulative` without a window | None |
| Shift | Equivalent: `time_shift` (`type: prior`) on a multi-stage measure | Equivalent: a `derived` input with `offset_window`; `offset_to_grain` has no Core form | None |
| Snapshot (RFC 0031) | None documented | Equivalent: `non_additive_dimension` (`window_agg: max`/`min` ↔ `pick: last`/`first`, `group_by` ↔ `per`) | None |
| `nested` (`grain`, `then`) | Equivalent: `multi_stage` with `grain.include` (formerly `add_group_by`) and `type: sum`/`avg`/`min`/`max` | None: metrics as dimensions (`Metric(..., group_by=[...])`) only filter, never re-aggregate | None: `GROUP BY` is excluded as "controlled by grain specification", and grain calculations are deferred to their own proposal |
| `nested` `timeGrain` | Partial: a time dimension in `grain.include` (not shown on the page) | None | None |
| `nested` `fillTimeGrain` | None documented | None | None |
| `total` `keep` | Equivalent: `grain.keep_only` (formerly `group_by`) | None | None (see `nested`) |
| `total` `exclude` | Equivalent: `grain.exclude` (formerly `reduce_by`) | None | None |
| Chaining | Equivalent: multi-stage measures may combine multi-stage measures. Cube warns that inputs without a shared `grain.include` can cross-join silently; Core evaluates each input at its reader's grouping, so it can't | Partial: derived metrics nest, but nothing nests a grouping | None: no metric references beyond `AGG` |
| `total` `removeFilters` | Partial: `filter: { exclude: [...] }` names the filters to drop; Core drops the ones on the dimensions the total drops | None | None |
| Query-level `rank` (RFC 0026) | Partial: Cube has a model-level `type: rank`; Core has rank only as a query calculation | None | None |

Two more layers, read on 2026-12-01:
- **Malloy:** [Ungrouped aggregates](https://docs.malloydata.dev/documentation/language/ungrouped-aggregates). The page shows no version.
- **LookML:** [Measure types](https://docs.cloud.google.com/looker/docs/reference/param-measure-types), latest release.

| Core measure kind | Malloy | LookML |
| --- | --- | --- |
| Base, derived | Equivalent: aggregate measures, and measures over measures | Equivalent: `sum`, `count_distinct`, ..., and `type: number` over measures |
| Windows | Partial: window functions in a query's `calculate:`, over result rows | Partial: `running_total` is computed on the returned rows, so it depends on sort order and row limits |
| Shift | Partial: `lag()` in `calculate:` | Equivalent: `period_over_period` (generated in SQL, on supported dialects) |
| Snapshot (RFC 0031) | None | None |
| `nested` | None: `nest:` returns a nested table, not a reduced value | None: needs a derived table |
| `total` `keep` | Equivalent: `all(expr, dims...)`. Its dimensions must be in the query's `group_by`, the same rule as this RFC's refusal | Partial: `percent_of_total` is computed on the returned rows (NULL past the row limit), with no fixed grain |
| `total` `exclude` | Equivalent: `exclude(expr, dims...)` | None |
| `removeFilters` | Not stated on the page used | None |
| Chaining | Partial: measures over `all()`/`exclude()` | None: post-SQL measures must not be referenced by other measures |

Two Cube features have no Core form. A multi-stage measure can drop query
filters with `filter: { exclude }`; see Alternatives. A `case` switch picks a
measure by a dimension's value. MetricFlow `conversion` metrics correspond to
RFC 0027's funnel operations, which are queries, not measures. This mapping
agrees with RFC 0032's Cube table: `include` ↔ `nested`, and `keep_only` and
`exclude` ↔ `total`. `docs/aeo/cube-gap-analysis.md` compares marketing pages,
not measure kinds, so it has nothing to reconcile.

**OSI export.** Base and derived measures export cleanly. Base measures become
dataset-scoped metrics with `FILTER (WHERE ...)`, and derived measures become
model-scoped `AGG` arithmetic, as long as the derived measure reads only base
measures. Windows, shifts, snapshots, nested and total measures have no
portable OSI form yet. They would go in `nonportable_extensions` under a
`hypequery` vendor entry. Nothing in this RFC has to change now to keep a
later export possible:

- The kinds are declarative records over measure and dimension names, with no
  SQL. A future OSI grain proposal can be targeted without parsing anything.
- `grain`, `keep` and `exclude` line up with Cube's `include`, `keep_only` and
  `exclude`, the most likely model for that proposal.

The one choice worth keeping is to never add measure-level SQL to these kinds,
so their meaning stays in the record.

## Alternatives considered

- **Keep them as query calculations only** (the status quo). Rejected by Cloud
  decision 0032: an unnamed per-query number can't be governed or chained.
- **One `multiStage` kind with modes**, as Cube's single `multi_stage` flag.
  Rejected: the modes share no fields and mean opposite things (finer or
  coarser grouping), and two kinds map one to one onto the calculation kinds
  and their planners.
- **A contract 4.** See Version.
- **Filters on the measure itself** (Cube allows them). Deferred: put the
  filter on the base measure the chain reads, which already has fixed filters.
- **Totals that always ignore the caller's filters**, as Tableau `FIXED`
  does. Rejected as the default: an unmarked total matches RFC 0026's query
  `total`, which is of what the filters select. `removeFilters` makes the
  choice explicit per measure.
- **A list of filters to remove** (Cube's `filter: { exclude: [...] }`).
  `removeFilters` follows the total's own `keep`/`exclude` instead, so a
  measure can't drop a filter on a dimension it still groups by.
- **Silently treating a missing kept dimension as dropped** (the first
  version of this RFC). Rejected: `productUnits` by region returned the grand
  total under a per-product name.
- **Relationship (qualified) grains.** Deferred: a grain through a `hasMany`
  would fan the first stage out. Local dimensions cover the Cloud use cases.

## Open questions

1. **Calendar-day averages without a range.** `fillTimeGrain` requires a
   bounded range. Should it default to the data's first and last bucket
   instead, like a filled series does without one?
2. **Model-level shift and window over a multi-stage measure.** The planner
   already evaluates them (query calculations prove it). Allowing a contract
   window or shift to wrap one needs RFC 0015's wrap-a-base-measure rule
   relaxed.
3. **Cumulative windows.** A running "average product peak" needs every row
   since the start of time per bucket. Worth an unbounded scan, or refuse
   forever?
4. **`then: count` and `median`.** "Number of products a region sold" is a
   `countDistinct` today; a `count` of groups would also count NULL groups.
5. **RFC 0032 and `other`.** Settled: both group by the bucketed value (see
   `having`, `orderBy`, `limit`, `other`).
6. **Depth 3.** Enough for every Cloud ask so far. Is a per-dataset limit
   wanted?
7. **Snapshot inputs.** "Latest headcount per unit, then average per region"
   is a nested measure over an RFC 0031 snapshot measure. It needs the
   snapshot's pick to run inside each stage; deferred until RFC 0031 lands.
8. **Other dialects.** The SQL is standard apart from `isNotDistinctFrom` and
   the `-OrNull` combinators, which the dialect rules already abstract.
   Postgres support needs an execution corpus run, nothing more in the design.
9. **A time zone per measure.** `timeGrain` follows the query's time zone.
   Should a measure be able to pin one ("business days in New York") so every
   caller gets the same buckets?
10. **Entity calendars for `fillTimeGrain`.** Counting a SKU with no sales in
    the range needs the set of SKUs from somewhere: a relationship to a
    dimension table, or a declared value list.
11. **Fewer scans.** Each base stage and each grouping rescans the scoped CTE.
    A planner could aggregate once at the finest grouping and roll up from
    there when every input is additive.

## Feature coverage (amends RFC 0003)

| Datasets feature | Portable representation or boundary |
| --- | --- |
| Aggregate of an aggregate (per a grain, then sum/avg/min/max) | Contract 3 `nested` measure kind (`measure`, `grain`, `timeGrain`, `fillTimeGrain`, `then`) |
| A measure at a fixed coarser grain | Contract 3 `total` measure kind (`measure`, `keep` or `exclude`) |
