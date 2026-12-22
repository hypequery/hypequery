---
title: "ClickHouse vs PostgreSQL: Which Database for Which Job?"
description: "ClickHouse vs Postgres compared on storage, updates, transactions, scaling and SQL, with every query tested on both, and when to run the two together."
seoTitle: "ClickHouse vs PostgreSQL: When to Use Each"
seoDescription: "ClickHouse vs Postgres compared: row vs column storage, updates and transactions, scaling, SQL differences tested on both, and when to run them together."
pubDate: 2026-12-19
heroImage: ""
slug: clickhouse-vs-postgres
status: published
tags:
  - ClickHouse
  - PostgreSQL
---

Use PostgreSQL as your application's system of record, for rows that are inserted, read and updated one at a time inside transactions. Use ClickHouse when you need aggregations over millions or billions of rows (dashboards, product analytics, logs, usage metering) to come back in well under a second. Most teams that adopt ClickHouse keep Postgres and copy the analytical tables across. Choosing one usually means choosing which job comes first.

The two are built for opposite workloads. PostgreSQL stores each row together in 8 kB pages and uses multiversion concurrency control so reads and writes don't block each other. ClickHouse calls itself "a high-performance, column-oriented SQL database management system (DBMS) for online analytical processing (OLAP)". Every claim about either database below was checked on postgresql.org and clickhouse.com on 19 December 2026, and every SQL example was run on PostgreSQL and on ClickHouse 26.6.

This page covers the general comparison. Three related pages go deeper. [ClickHouse vs Postgres for app analytics](/guides/clickhouse-vs-postgres-app-analytics) runs the same queries on a million events in both databases, for teams deciding whether their app's analytics have outgrown Postgres. For slow Postgres dashboards today, start with [what to try inside Postgres first](/postgres-analytics). Once you've decided to add ClickHouse, [Postgres to ClickHouse](/postgres-to-clickhouse) compares the replication options.

## Quick answers

### Is ClickHouse faster than PostgreSQL?

For aggregations that read a large share of a table, usually yes, by a wide margin. ClickHouse reads only the columns a query names, compressed, and spreads the work across cores and servers. For fetching a few rows by key, Postgres is faster. In our [million-event test](/guides/clickhouse-vs-postgres-app-analytics), Postgres answered an indexed lookup in under a millisecond, and ClickHouse took 6 to 10 ms.

### Can ClickHouse replace PostgreSQL?

Not as an application's transactional database. ClickHouse's multi-statement transactions are experimental and not supported in ClickHouse Cloud, there is no `INSERT ... ON CONFLICT`, and its `UPDATE` statement is in beta and designed for changing about 10% of a table or less. Those are everyday requirements for an orders, users or billing table.

### Can PostgreSQL replace ClickHouse?

For analytics on modest data, yes. Indexes, rollup tables and a read replica cover a lot. It stops working when dashboards must scan most of a table that grows by millions of rows a month. The [slow Postgres analytics guide](/postgres-analytics) lists the fixes to try first.

### Should I use ClickHouse and PostgreSQL together?

Using both is the most common setup. Postgres takes the app's writes, ClickHouse serves analytical reads, and change data capture (CDC) or batch copies move rows between them. ClickHouse can also query Postgres directly with its `postgresql()` table function, which helps with small dimension tables and one-off backfills.

## ClickHouse vs PostgreSQL at a glance

| | PostgreSQL | ClickHouse |
| --- | --- | --- |
| Built for | Transactions (OLTP): many small reads and writes | Analytics (OLAP): scans and aggregations over large tables |
| Storage layout | Rows stored together in fixed-size pages, usually 8 kB | Each column stored separately and compressed |
| Concurrency model | MVCC: "reading never blocks writing and writing never blocks reading" | Inserts create new data parts that merge in the background |
| Transactions | Full ACID, multi-statement, up to Serializable | A single `INSERT` into one partition is atomic; multi-statement transactions are experimental and not in ClickHouse Cloud |
| Updates and deletes | `UPDATE`, `DELETE`, `INSERT ... ON CONFLICT` | Lightweight `UPDATE` (beta) and `DELETE` that mark rows; `ReplacingMergeTree` for upserts |
| Indexes | B-tree and other indexes that find individual rows | A sparse primary index over the sort key, plus skip indexes |
| Scaling out | One primary server; parallel query uses multiple CPUs on it | Shards spread the data and the work, replicas add copies |
| Licence | PostgreSQL License, "similar to the BSD or MIT licenses" | Apache 2.0 |

## How they store data, and why it matters

PostgreSQL keeps every column of a row together. Each row has a header of about 23 bytes with transaction stamps, followed by the column values, and rows live in 8 kB pages. That's the right layout for "load order 1042 and change its status", because one page read gets the whole row and MVCC lets the update happen without blocking readers.

ClickHouse stores each column in its own compressed files, sorted by the table's `ORDER BY` key. A query such as `SELECT country, sum(revenue) ... GROUP BY country` reads two columns and skips the rest. Compression works better on a column of similar values than on mixed rows, so the table is also smaller on disk. In our [million-event test](/guides/clickhouse-vs-postgres-app-analytics), the same events took 147 MB in Postgres, indexes included, and 18 MiB in ClickHouse.

The cost is the other direction. To find a single row, ClickHouse reads whole granules (8,192 rows by default) of every column the query names, so a point lookup does more work than a B-tree probe in Postgres.

## Updates, deletes and transactions

Updates and transactions are where most teams find out whether they can move a table.

- Postgres has row-level `UPDATE` and `DELETE`, `INSERT ... ON CONFLICT DO UPDATE` for upserts, and multi-statement transactions. Its MVCC model holds its no-blocking guarantee "even when providing the strictest level of transaction isolation", which Postgres calls Serializable Snapshot Isolation.
- ClickHouse documents that a single `INSERT` into one partition of a MergeTree table "succeeds or is rejected as a whole". Multi-statement `BEGIN`/`COMMIT` transactions are labelled experimental, need extra setup, and are "Not supported in ClickHouse Cloud".
- ClickHouse's lightweight `UPDATE` is in beta. It writes patch parts that queries apply straight away and merges fold in later. The docs say it is designed for about 10% of a table or less, and it can't change primary key, partition key or TTL columns. The table also needs two block-number settings enabled before the statement works.
- ClickHouse's lightweight `DELETE` marks rows with a hidden `_row_exists` column, and the data leaves storage only when a later merge runs. The docs warn that "for an unspecified period, data is not actually deleted from storage".
- ClickHouse upserts are usually modelled with `ReplacingMergeTree`. You insert a new version of the row, and the engine keeps the latest version per sort key after a merge, or at query time with `FINAL`.

In short, data that's appended and then aggregated (events, logs, metrics, CDC copies of Postgres tables) fits ClickHouse well. Data that's edited row by row inside transactions belongs in Postgres.

## SQL differences between PostgreSQL and ClickHouse

Most analytical SQL runs on both. We ran each row of this table on PostgreSQL and on ClickHouse 26.6.2 on 19 December 2026, against the same 5,000 generated rows. Both returned identical results.

| Task | PostgreSQL | ClickHouse |
| --- | --- | --- |
| Truncate a timestamp to the month | `date_trunc('month', ts)` | `toStartOfMonth(ts)`. `date_trunc('month', ts)` also works |
| Conditional count | `count(*) FILTER (WHERE kind = 'purchase')` | `countIf(kind = 'purchase')`. `count() FILTER (WHERE ...)` also works |
| Exact distinct count | `count(DISTINCT uid)` | `uniqExact(uid)` or `count(DISTINCT uid)` |
| Approximate distinct count | None built in; needs an extension | `uniq(uid)` |
| Exact 95th percentile | `percentile_cont(0.95) WITHIN GROUP (ORDER BY v)` | `quantileExactInclusive(0.95)(v)` |
| Top 2 rows per group | `row_number() OVER (PARTITION BY kind ...)` in a subquery, then `WHERE r <= 2` | `... ORDER BY kind, n DESC LIMIT 2 BY kind` |
| Upsert | `INSERT ... ON CONFLICT (id) DO UPDATE` | No `ON CONFLICT`. Insert a new version into a `ReplacingMergeTree` table and read with `FINAL` |

Watch the percentiles. ClickHouse's plain `quantile()` is approximate and can return a different value on each run. Use an exact variant when the number has to match a Postgres report. More translations are in [Postgres and MySQL to ClickHouse SQL equivalents](/blog/postgres-mysql-to-clickhouse-sql-equivalents).

## Scaling

PostgreSQL scales up: a bigger primary, read replicas for read traffic, and parallel query, which uses several CPUs on one server to answer a single query faster. The Postgres docs also note that "many queries cannot benefit from parallel query".

ClickHouse also scales out. A `Distributed` table spreads rows across shards on separate hosts and runs a query on every shard in parallel. Replicas, coordinated by ClickHouse Keeper, add redundancy. ClickHouse Cloud separates storage from compute and bills compute per minute, and an idle service scales to zero.

## When to choose PostgreSQL

- It's your application database, holding users, orders, subscriptions and permissions that change row by row under constraints and transactions.
- Analytics are per entity and indexed. "This customer's last 30 days" is an index range scan, and Postgres answers it in milliseconds.
- You need strict consistency between a write and the number on screen.
- The data is small enough that full-table aggregations finish inside your latency budget, with headroom for a year of growth.

## When to choose ClickHouse

- Dashboards scan most of a large table, with time series over months, distinct users, percentiles, and top N per group over hundreds of millions of rows.
- Analytics is a product feature, such as customer-facing dashboards, usage-based billing and analytics APIs, where many users query at once.
- The data is append-heavy. Events, logs, traces and metrics arrive all day and are rarely edited.
- The events table dwarfs the rest of the database, and its backups and vacuum are driven by data that's only ever appended and aggregated.

## Running both: Postgres for the app, ClickHouse for analytics

The usual setup is:

1. Keep writes in Postgres.
2. Replicate the analytical tables to ClickHouse with CDC (ClickPipes, PeerDB or Debezium) or a scheduled batch copy. [Postgres to ClickHouse](/postgres-to-clickhouse) compares the options and covers handling deletes and updates once they land.
3. Point dashboards, analytics APIs and agents at ClickHouse.

For small lookups, ClickHouse's [`postgresql()` table function](https://clickhouse.com/docs/sql-reference/table-functions/postgresql) reads a Postgres table in place. Simple `WHERE` conditions (`=`, `!=`, `>`, `<`, `IN`) run on the Postgres server; joins, aggregations and sorting run in ClickHouse after the rows arrive.

Once ClickHouse is serving reads, application code needs a way to query it safely. hypequery gives you typed ClickHouse queries in [TypeScript](/clickhouse-typescript) and [Python](/clickhouse-python), generated from your schema. It also has a [semantic layer](/clickhouse-semantic-layer) that defines metrics once for APIs, dashboards and [AI agents over MCP](/clickhouse-mcp).

## Sources

All read on 19 December 2026.

- PostgreSQL (19 documentation): [MVCC introduction](https://www.postgresql.org/docs/current/mvcc-intro.html), [page layout](https://www.postgresql.org/docs/current/storage-page-layout.html), [parallel query](https://www.postgresql.org/docs/current/parallel-query.html), [aggregate functions](https://www.postgresql.org/docs/current/functions-aggregate.html), [licence](https://www.postgresql.org/about/licence/)
- ClickHouse: [introduction](https://clickhouse.com/docs/intro), [transactional guarantees](https://clickhouse.com/docs/guides/developer/transactional), [UPDATE](https://clickhouse.com/docs/sql-reference/statements/update), [DELETE](https://clickhouse.com/docs/sql-reference/statements/delete), [horizontal scaling](https://clickhouse.com/docs/architecture/horizontal-scaling), [sparse primary indexes](https://clickhouse.com/docs/guides/best-practices/sparse-primary-indexes), [postgresql table function](https://clickhouse.com/docs/sql-reference/table-functions/postgresql), [pricing](https://clickhouse.com/pricing), [GitHub repository](https://github.com/ClickHouse/ClickHouse) (licence)
