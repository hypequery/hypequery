# RFC 0032: Fixed-grain (nested) calculations

- Status: Proposed
- Version: none (an additive calculation kind in expression extension 2)
- Amends: RFC 0026 (query-scoped calculations)

## Summary

A `nested` calculation aggregates a measure in two stages. First it computes
the measure per group of the query's dimensions plus a finer **grain**. Then
it aggregates those values with `then` per group of the query's dimensions:

```json
{ "name": "avg_units_per_product", "nested": { "measure": "units", "grain": ["product"], "then": "avg" } }
```

Over rows at product × SKU × location grain, with `dimensions: ["region"]`,
this is "the average, over products, of each product's units, by region". No
published measure can say that, because the inner grouping is not the query's.

Together with RFC 0026's `total` (the measure at a coarser grain, repeated on
each row), this covers Cube's multi-stage measure grain modes:

| Cube (`multi_stage`) | hypequery |
| --- | --- |
| `grain: { include: [product] }`, `type: avg` | `nested: { measure, grain: ["product"], then: "avg" }` |
| `grain: { keep_only: [product] }`, `type: sum` | `total: { measure, of: ["product"] }` |
| `grain: { exclude: [sku] }`, `type: sum` | `total: { measure, of: <selected dimensions without sku> }` |

## Motivation

Analysts ask for an aggregate of an aggregate all the time: average order
value per customer, average daily revenue per store, the busiest product's
units in each region, the number of products a region sold. Each one needs a
measure computed at a grain finer than the result's, then reduced to the
result's grain.

Without this, a caller either publishes a SQL-sourced dataset (RFC 0028) for
every such question, or pulls rows at the fine grain and reduces them client
side. The second is wrong whenever the result was limited, cannot be
permission-checked against the contract, and moves far more rows than the
answer needs.

## Query shape

`nested` is a calculation kind (RFC 0026). The entry has exactly two members,
`name` and `nested`, and `nested` has exactly three:

| Member | Value |
| --- | --- |
| `measure` | An input reference: a published measure, or the output of an earlier `filter` or `formula` entry. The query need not select it. |
| `grain` | A non-empty array of distinct dimension names, local or one-hop qualified (`customer.segment`), never `period`. |
| `then` | `sum`, `avg`, `min` or `max`. |

Envelope validation (decidable from the query) fails with
`HQ_EXPRESSION_INVALID_QUERY` at the member when `grain` is empty, repeats a
name or names `period`, when `then` is not one of the four values, and when
`measure` names a later entry or an earlier output of another kind. An unknown
member fails with `HQ_EXPRESSION_UNKNOWN_FIELD`, as for every other kind.

Against the contract (data plane and executor), with `input-invalid`:

- `measure` is a measure the caller may see (RFC 0019). A hidden measure
  fails exactly as an unknown one. It must not be a window or shift measure,
  nor depend on one: a time measure has no value per grain group in this
  version.
- Every `grain` name is a dimension the caller may group by: groupable,
  visible, and for a qualified name one hop over a queryable relationship.
- The output counts toward `maxMeasures` like every calculation output. The
  inner grouping, the query's dimensions plus the grain, stays within
  `maxDimensions`, the ceiling on how wide any one grouping may be.

A grain name the query also selects is allowed. The union of the two lists is
the inner grouping, so a grain fully covered by the selected dimensions leaves
one inner group per result row, and `nested` returns the measure itself for
every `then`. This keeps a dashboard tile valid as its dimensions change.

### Output

One column named `name`, of type `number`. In `meta.calculations` it is
reported as:

```json
{ "name": "avg_units_per_product", "kind": "nested", "calculation": "avg_units_per_product", "measure": "units", "type": "number" }
```

`kind: "nested"` is new. A result validator that predates this RFC refuses it,
so a consumer must accept the new kind before it requests one.

The output can be ordered by and used in `having`. It is not an input to any
other calculation in this version: it is computed in the outer stage, after
formulas, ranks, shares and totals.

## Semantics

Let D be the query's dimensions, plus `period` when `by` is present, and G
the grain. Then:

1. **Inner stage.** Select the rows the query selects: the same `filters`,
   `segments`, tenant predicate, row policies (RFC 0020), enforced
   constraints (RFC 0019) and `other` bucketing. Group them by D ∪ G and
   evaluate `measure` per group, exactly as a query selecting it would, with
   its own fixed filters and relationship joins.
2. **Outer stage.** Group the inner rows by D and aggregate the inner values
   with `then`. SQL NULL semantics apply: `avg`, `sum`, `min` and `max` skip
   NULL values, and a group whose inner values are all NULL yields NULL.
3. **Join.** Each result row takes the outer value of its D group, matched
   NULL-safely (`isNotDistinctFrom`). With D empty, the single outer value
   applies to the one result row.

NULL grain values form their own inner group, as `GROUP BY` does. The inner
stage is never a filled series (RFC 0029). A `fill`ed bucket has no source
rows, so its nested value is NULL.

Which `then` is meaningful depends on the inner measure. `avg`, `min` and
`max` read any measure: they reduce per-group values, so a `countDistinct` or
`avg` inner measure is reduced correctly. `then: "sum"` over an additive inner
measure (`sum`, `count`) equals the measure itself at D, so it adds nothing;
over a non-additive one it is the sum of per-group values. That is the
intended meaning (a sum of per-product distinct customers counts a customer
once per product), not an approximation of the measure.

## SQL shape (ClickHouse)

The inner stage is planned by the same planner as the query, with D ∪ G as
its dimensions and `measure` as its only measure, and rendered with the
query's parameters. The outer stage and the join sit in the RFC 0026 window
layer, beside non-additive `share` and `total` denominators:

```sql
SELECT `region`, `units`, `_hq_calc_0` AS `avg_units_per_product`
FROM (
  SELECT `_hq_calc`.*, `_hq_nested_0`.`_hq_total` AS `_hq_calc_0`
  FROM (<the query's grouped statement>) AS `_hq_calc`
  LEFT JOIN (
    SELECT `region` AS `_hq_key_0`, toNullable(avg(`units`)) AS `_hq_total`
    FROM (<inner statement: GROUP BY region, product>) AS `_hq_nested_source`
    GROUP BY `region`
  ) AS `_hq_nested_0` ON isNotDistinctFrom(`_hq_calc`.`region`, `_hq_nested_0`.`_hq_key_0`)
) AS `_hq_calc_windowed`
ORDER BY ...
LIMIT 100
```

Joined key columns are renamed (`_hq_key_<i>`) so no joined column shares a
name with an inner one. With more than one join, ClickHouse would otherwise
qualify the duplicate names in `_hq_calc.*`, and the outer stage could not
read them. Non-additive `share` and `total` denominators use the same rule.

The joined value is selected through `toNullable`, so a result row with no
match (a `fill`ed bucket) reads NULL whatever the server's `join_use_nulls`
setting, never the type's default 0. Joined denominators do the same.

Tenant scoping, row policies and filters are applied inside the inner
statement by the planner that applies them everywhere else, so the outer
stage reads only rows the caller may see. A caller can't widen the inner
stage: it shares the query's predicate, and every grain name is checked
against what the caller may group by.

Engines without the join-and-regroup shape refuse a `nested` calculation by
name. The datasets client refuses it on non-ClickHouse dialects. The portable
executor refuses it as `unsupported-capability` with reason
`HQ_PORTABLE_QUERY_CALCULATION_DIALECT`, as it does a non-additive `share`.

## Interaction with the rest of the query

- **Other calculations.** `nested` may read an earlier `filter` (a
  conditional inner measure) or `formula` (for example a ratio per product)
  output. Neither `shift`, `window` nor `compare` outputs are accepted, and no
  later entry may read a `nested` output.
- **`having`** applies after the nested value is joined, so it can keep only
  the groups whose nested value passes. It never filters the inner stage.
- **`limitBy`, `limit` and `offset`** apply after the join. A nested value is
  of everything the filters select, never of the page.
- **`other`.** The inner stage reads the bucketed dimension, so its grouping
  matches the result rows. A grain that names the bucketed dimension groups
  by the bucketed value.
- **Time.** With `by`, `period` is always part of D: each period's value is
  computed within that period. The grain cannot be finer in time than `by`
  in this version (see Future work).
- **Cache.** A query with any calculation has no portable cache key (RFC
  0026), so it runs uncached. No preimage or key changes.

## Conformance

`query-calculations-v1` (RFC 0026) gains `nested` cases:

- **Success:** each `then`; a qualified grain; a grain overlapping a selected
  dimension; an input from an earlier `filter` and `formula`; `having` and
  `orderBy` on the output.
- **Rejections:** an empty, duplicate or `period` grain; an unknown `then`; a
  missing member; an unknown member; a forward reference; an input that is a
  `shift`, `window`, `compare`, `rank`, `share`, `total` or `nested` output;
  `nested` as the input of `rank`, `share`, `total` or `formula`.

`cache-preimages-v1/rejections.json` gains `query-nested-uncacheable`.
Execution evidence joins `drafts/query-calculations-v1/rows.json`. Python has
not implemented `query-calculations-v1`, and its closed envelope refuses the
field.

## Model-level nested measures (deferred)

RFC 0034 takes this up: contract 3 `nested` and `total` measure kinds, with
chaining.

A published measure with the same shape is the natural next step:

```ts
measure.nested('units', { grain: ['product'], then: 'avg' })
```

It needs a contract 4 measure kind and a catalog rule for how it behaves when
the query's dimensions already include the grain. It also needs a decision on
whether a nested measure may itself be nested. This RFC keeps the query-scoped
form only, so the semantics can settle before they are frozen into a
contract.

## Future work

- **A finer time grain** (`grain: { by: "day" }` under `by: "month"`) for
  "average daily revenue per month". The outer stage needs each inner bucket
  truncated to the outer one, in the query's time zone.
- **`count` and `median`** as `then`.
- **Nested outputs as calculation inputs**, which needs a second window layer.

## Compatibility

Additive. Every query valid before this RFC is valid and means the same thing.
A peer that predates it refuses a `nested` entry as an unknown member, so a new
caller talking to an old executor gets an error, never a silently wrong answer.
