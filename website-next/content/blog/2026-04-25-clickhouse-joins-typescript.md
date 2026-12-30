---
title: "ClickHouse JOIN Types: ANY vs ALL, SEMI, ANTI and ARRAY JOIN"
description: "Every ClickHouse JOIN type with tested output, from ANY vs ALL strictness to SEMI, ANTI and ARRAY JOIN, with TypeScript examples using hypequery."
seoTitle: "ClickHouse JOIN Types: ANY vs ALL, SEMI, ANTI and ARRAY JOIN"
seoDescription: "Every ClickHouse JOIN type with tested output: ANY vs ALL, SEMI and ANTI joins, why LEFT JOIN returns 0 instead of NULL, NULL keys, ARRAY JOIN and join algorithms."
pubDate: 2026-04-25
updatedAt: 2026-11-30
heroImage: ""
slug: clickhouse-joins-typescript
status: published
---

ClickHouse supports the standard SQL joins (INNER, LEFT, RIGHT, FULL and CROSS) and adds a strictness keyword (ALL, ANY, SEMI, ANTI or ASOF) that changes how many matches you get back. It also has ARRAY JOIN, which turns an array column into rows and does not join two tables at all.

Two defaults surprise people coming from Postgres. A LEFT JOIN fills the columns of rows without a match with the type's default value (0 or an empty string) instead of NULL. And `ANY INNER JOIN` keeps one row per key from both sides, so it can drop left rows that do have a match. Every result on this page was checked on ClickHouse 26.6.

## ClickHouse join types at a glance

| Join | Returns | Typical use |
|------|---------|-------------|
| `INNER JOIN` | Rows that match on both sides | Orders placed by known users |
| `LEFT JOIN` | All left rows, matched right rows where they exist | Events enriched with user metadata |
| `RIGHT JOIN` | All right rows, matched left rows where they exist | Rarely needed: swap the tables and use LEFT |
| `FULL OUTER JOIN` | All rows from both sides | Comparing two sets |
| `CROSS JOIN` | Every pair of rows | Small dimension grids |
| `ANY ... JOIN` | At most one match per key | Lookups where duplicates would inflate totals |
| `LEFT SEMI JOIN` | Left rows that have a match, once each | Users who placed an order |
| `LEFT ANTI JOIN` | Left rows with no match | Users who never placed an order |
| `ASOF JOIN` | The closest earlier (or later) match | Prices or states at the time of an event |
| `ARRAY JOIN` | One row per array element | Tags, event properties, nested data |

The examples below use two small tables:

```sql
CREATE TABLE l (id UInt32, v String) ENGINE = Memory;
INSERT INTO l VALUES (1,'a'), (1,'a2'), (2,'b'), (3,'c');

CREATE TABLE r (id UInt32, w String, n UInt32) ENGINE = Memory;
INSERT INTO r VALUES (1,'x',10), (1,'y',20), (2,'z',30), (4,'q',40);
```

Key 1 appears twice on each side, key 3 exists only on the left and key 4 only on the right.

## How ClickHouse executes a JOIN

For most joins ClickHouse reads one side into an in-memory hash table (the build side) and streams the other side past it. The memory a join needs is roughly the size of the build side.

Two defaults changed in ClickHouse 24.12:

- `join_algorithm` defaults to `direct,parallel_hash,hash`. ClickHouse uses a direct key lookup when the right side is a dictionary or a key-value table such as EmbeddedRocksDB, and otherwise a hash table built in parallel.
- `query_plan_join_swap_table = 'auto'` lets the planner choose the build side, so it can put the smaller table into the hash table even if you wrote it on the left.

The swap only applies to `ALL` joins written with `ON`. For `ANY`, `SEMI` and `ANTI` joins, for `USING`, and on versions before 24.12, the right-hand table is the build side, so keep the smaller table on the right.

When the build side does not fit in memory, set `join_algorithm` to `grace_hash`, which splits both sides into buckets that can spill to disk, or to `partial_merge` or `full_sorting_merge`, which sort instead of hashing and use less memory. `max_bytes_in_join` caps the hash table, so a bad join fails instead of taking all the server's memory.

ClickHouse is built for aggregating one wide table, so the usual alternatives to a join in a hot path still apply. Use [dictionaries](https://clickhouse.com/docs/en/sql-reference/dictionaries) for lookup tables, [materialized views](/blog/a-guide-to-materialized-views-in-clickhouse) that join at insert time, or a denormalized table. For moderate data sizes, joins work fine.

## INNER JOIN

Returns only rows where the condition matches on both sides.

```sql
SELECT l.id, v, w
FROM l
INNER JOIN r ON l.id = r.id
```

```
1  a   x
1  a   y
1  a2  x
1  a2  y
2  b   z
```

Key 1 has two rows on each side, so it produces four output rows. This is the default `ALL` strictness, which returns every matching pair. If a sum comes out higher than expected after a join, duplicate keys on the right are the usual cause.

## LEFT JOIN, and why you get 0 instead of NULL

Returns every left row, with right-side columns filled in where there is a match.

```sql
SELECT l.id, v, w, n
FROM l
LEFT JOIN r ON l.id = r.id
```

```
...
3  c      0
```

Row 3 has no match. With the default `join_use_nulls = 0`, ClickHouse fills the missing columns with the type's default value, so `w` is an empty string and `n` is `0` and stays `UInt32`. An average or a count of non-empty values over those columns cannot tell a real zero from a missing row.

Set `join_use_nulls = 1` for standard SQL behaviour. The right-side columns become `Nullable`, and rows without a match get NULL:

```sql
SELECT l.id, v, w, n
FROM l
LEFT JOIN r ON l.id = r.id
SETTINGS join_use_nulls = 1
-- 3  c  \N  \N   (n is now Nullable(UInt32))
```

Nullable columns are a little slower, so many teams keep the default and instead check a right-side column that is never empty in a real match.

## RIGHT JOIN

The mirror of LEFT JOIN. It returns every right row, with left-side columns filled where there is a match.

```sql
SELECT o.order_id, o.amount, u.id AS user_id, u.name
FROM orders o
RIGHT JOIN users u ON o.user_id = u.id
```

You can always rewrite it as a LEFT JOIN by swapping the tables, which most people find easier to read:

```sql
SELECT o.order_id, o.amount, u.id AS user_id, u.name
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
```

## FULL OUTER JOIN

Returns all rows from both tables, with default values (or NULLs, with `join_use_nulls = 1`) on the side that has no match.

```sql
SELECT a.user_id AS user_a, b.user_id AS user_b
FROM cohort_a a
FULL OUTER JOIN cohort_b b ON a.user_id = b.user_id
```

Use it to compare two sets, such as users in either cohort or in one but not the other.

## ANY vs ALL: join strictness

The strictness keyword goes before the join type, as in `ALL INNER JOIN` or `ANY LEFT JOIN`. `ALL` is the default (set by `join_default_strictness`) and returns every matching pair, as in the INNER JOIN example above.

`ANY` returns at most one match per key. What that means depends on the join type.

**ANY LEFT JOIN** keeps every left row and attaches one matching right row:

```sql
SELECT l.id, v, w
FROM l
ANY LEFT JOIN r ON l.id = r.id
```

```
1  a   x
1  a2  x
2  b   z
3  c
```

**ANY INNER JOIN** keeps one row per key from both sides. The left row `a2` disappears, even though it has a match:

```sql
SELECT l.id, v, w
FROM l
ANY INNER JOIN r ON l.id = r.id
```

```
1  a  x
2  b  z
```

Most people expect `a2` to stay. If you want every left row that has a match, with one right row attached, use `LEFT SEMI JOIN` (next section). The older behaviour, where ANY INNER JOIN only deduplicated the right side, is still available with `any_join_distinct_right_table_keys = 1`, a setting kept for legacy compatibility.

Do not rely on which matching row ANY picks. `join_any_take_last_row = 1` changes the choice, but if the row matters, deduplicate the right side yourself first, for example with `argMax` or `LIMIT 1 BY`.

## SEMI and ANTI joins

A semi join answers "does a match exist?" without multiplying rows. An anti join answers "is there no match?".

```sql
-- Left rows with at least one match, once each
SELECT l.id, v
FROM l
LEFT SEMI JOIN r ON l.id = r.id
-- 1 a, 1 a2, 2 b

-- Left rows with no match
SELECT l.id, v
FROM l
LEFT ANTI JOIN r ON l.id = r.id
-- 3 c
```

`RIGHT SEMI JOIN` and `RIGHT ANTI JOIN` work the same way from the right side; here `RIGHT ANTI JOIN` returns key 4. A semi join can still select right-side columns, and their values come from one matching row.

`WHERE id IN (SELECT id FROM r)` returns the same rows as a left semi join and is often the simplest way to write it.

## Extra conditions, inequalities and CROSS JOIN

An `ON` clause can combine an equality with other conditions, and ClickHouse applies them during the join:

```sql
SELECT l.id, v, w, n
FROM l
INNER JOIN r ON l.id = r.id AND r.n > 15
-- 1 a y 20, 1 a2 y 20, 2 b z 30
```

`OR` between equalities also works. A join with only an inequality, such as `ON l.id < r.id`, runs too, but its query plan is a join followed by a filter. ClickHouse builds every pair of rows and then drops the ones that fail. That is a `CROSS JOIN` with a `WHERE`, and on large tables it is expensive.

```sql
SELECT count() FROM l CROSS JOIN r  -- 16: 4 rows × 4 rows
```

For "the closest earlier row", use [ASOF JOIN](/blog/clickhouse-asof-join-typescript) instead of an inequality join.

## NULL keys do not match

As in standard SQL, a NULL key never equals another NULL. Use `<=>` or `isNotDistinctFrom` when it should:

```sql
-- ln and rn each hold the Nullable(UInt32) values 1 and NULL
SELECT count() FROM ln INNER JOIN rn ON ln.k = rn.k;                    -- 1
SELECT count() FROM ln INNER JOIN rn ON ln.k <=> rn.k;                  -- 2
SELECT count() FROM ln INNER JOIN rn ON isNotDistinctFrom(ln.k, rn.k);  -- 2
```

## ARRAY JOIN: not a relational join

ARRAY JOIN flattens an array column into one row per element. It does not join two tables.

```sql
-- page_views: ('/a', ['x','y']), ('/b', [])
SELECT page_path, tag
FROM page_views
ARRAY JOIN tags AS tag
-- /a x
-- /a y
```

Rows with an empty array disappear. `LEFT ARRAY JOIN` keeps them, with the element type's default value:

```sql
SELECT page_path, tag
FROM page_views
LEFT ARRAY JOIN tags AS tag
-- /a x
-- /a y
-- /b
```

The `arrayJoin(tags)` function does the same thing as `ARRAY JOIN`, written inside the `SELECT` list. Tag analytics, event properties and joining an element's index are covered in the full [ClickHouse ARRAY JOIN guide](/blog/clickhouse-array-join-typescript).

## JOINs in TypeScript with hypequery

The builder has typed `innerJoin()`, `leftJoin()`, `rightJoin()` and `fullJoin()` methods (see the [joins docs](/docs/query-building/joins)), and [join relationships](/docs/query-building/join-relationships) let you declare a join once and apply it by name in any query.

For join shapes the builder does not cover, such as ANY, SEMI or ANTI strictness, use raw SQL with parameters:

```typescript
import { compiled, createQueryBuilder } from '@hypequery/clickhouse';
import type { Schema } from './schema';

const db = createQueryBuilder<Schema>({ url: 'http://localhost:8123' });

const result = await db.query<{
  order_id: string;
  amount: string;
  user_name: string;
}>(compiled`
  SELECT
    o.order_id,
    toString(o.amount) AS amount,
    u.name AS user_name
  FROM orders o
  LEFT JOIN users u ON o.user_id = u.id
  WHERE o.tenant_id = ${tenantId}
    AND o.created_at >= ${fromDate}
`);
```

The type parameter tells TypeScript what each row looks like. For single-table queries, which cover most ClickHouse analytics, the typed builder handles `WHERE`, `GROUP BY`, `ORDER BY`, aggregations and time bucketing.

## Summary

| Join | Watch out for |
|------|---------------|
| INNER JOIN | Duplicate keys on either side multiply rows |
| LEFT JOIN | Unmatched columns are 0 or '' unless `join_use_nulls = 1` |
| RIGHT JOIN | Rewrite as LEFT JOIN for readability |
| FULL OUTER JOIN | Same default-value behaviour on both sides |
| ANY INNER JOIN | Keeps one row per key from both sides |
| LEFT SEMI JOIN | Right-side columns come from one matching row |
| LEFT ANTI JOIN | Returns only left rows with no match; right-side columns are defaults |
| Inequality-only ON | Runs as a cross join plus a filter |
| ARRAY JOIN | Drops empty arrays; LEFT ARRAY JOIN keeps them |

---

Related: [ClickHouse ASOF JOIN](/blog/clickhouse-asof-join-typescript) · [ClickHouse ARRAY JOIN](/blog/clickhouse-array-join-typescript) · [ClickHouse Query Builder](/clickhouse-query-builder) · [ClickHouse TypeScript Guide](/clickhouse-typescript)
