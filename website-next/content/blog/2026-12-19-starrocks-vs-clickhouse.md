---
title: "StarRocks vs ClickHouse: Joins, Updates and Data Lakes"
description: "StarRocks vs ClickHouse compared on architecture, joins, updates, data lakes, SQL compatibility and ecosystem, checked on each project's own docs."
seoTitle: "StarRocks vs ClickHouse: Joins, Updates, Lakes"
seoDescription: "StarRocks vs ClickHouse: MySQL protocol vs ClickHouse SQL, join optimisation, primary key upserts vs ReplacingMergeTree, data lakes, and which to choose."
pubDate: 2026-12-19
heroImage: ""
slug: starrocks-vs-clickhouse
status: published
tags:
  - ClickHouse
  - StarRocks
---

Choose StarRocks when your queries join many normalised tables, when rows need frequent upserts by primary key, or when you want to query a data lake in place through the MySQL protocol. Choose ClickHouse when you want the larger ecosystem and a wide function library for analytics on events, logs and time series, usually on wide, denormalised tables. Both are open-source, columnar, massively parallel analytical databases under Apache 2.0, and both can answer queries in well under a second.

Every StarRocks claim below was checked on docs.starrocks.io and the StarRocks GitHub repository on 19 December 2026, and every ClickHouse claim on clickhouse.com and GitHub the same day. We haven't run a benchmark for this page, so it has no speed numbers.

## Quick answers

### Is StarRocks faster than ClickHouse?

There's no general answer, and we didn't test it. Both use vectorised execution on columnar data. Their docs point in different directions on joins. StarRocks puts a cost-based optimiser with join reordering at the centre of its design. ClickHouse's own best-practice guide says that for latency-sensitive queries "denormalization is strongly recommended". If your workload is many-table joins, test StarRocks. If it's aggregations over one wide table, both are strong candidates.

### Is StarRocks compatible with MySQL?

StarRocks says it is "Compatible with MySQL protocols and standard SQL", so MySQL clients and drivers can connect to it. ClickHouse speaks its own native and HTTP protocols and also accepts MySQL and PostgreSQL wire-protocol clients, but the SQL you send is ClickHouse SQL, with its own large library of analytical functions.

### Does StarRocks support updates?

Yes. StarRocks says data "can be ingested at a high speed and updated and deleted in real time". Its Primary Key table replaces an existing row when a new row arrives with the same key, using a delete-plus-insert strategy. ClickHouse handles upserts with `ReplacingMergeTree`, which keeps the latest row version after a merge or at query time with `FINAL`. Its lightweight `UPDATE` statement is in beta.

### Who maintains StarRocks?

StarRocks describes itself as "A Linux Foundation project" in its GitHub repository, licensed under Apache 2.0. ClickHouse, Inc., incorporated in 2021, develops ClickHouse in the open under Apache 2.0. On 19 December 2026, the StarRocks repository had about 12.4k GitHub stars and ClickHouse about 51.6k.

## StarRocks vs ClickHouse at a glance

| | StarRocks | ClickHouse |
| --- | --- | --- |
| Self-description | "a next-generation, blazing-fast massively parallel processing (MPP) database" | "a high-performance, column-oriented SQL database management system (DBMS) for online analytical processing (OLAP)" |
| Nodes | Frontends (FE) plus backends (BE) with local storage, or compute nodes (CN) over remote storage | Servers that store and query data; shards and replicas coordinated by ClickHouse Keeper |
| Storage modes | Shared-nothing (local disks) or shared-data (object storage such as S3, GCS, Azure Blob or MinIO, or HDFS) | Local disks self-hosted; object storage with separate compute in ClickHouse Cloud |
| Client protocol | MySQL protocol and standard SQL | Native and HTTP protocols, plus MySQL and PostgreSQL wire protocols; ClickHouse SQL |
| Joins | Cost-based optimiser on by default, with join reordering | Join reordering on by default since 25.12; denormalising and dictionaries recommended for latency-sensitive queries |
| Upserts | Primary Key table: a row with an existing key replaces it | `ReplacingMergeTree`; lightweight `UPDATE` (beta) and `DELETE` |
| Table types | Duplicate Key, Aggregate, Unique Key, Primary Key | MergeTree family: MergeTree, ReplacingMergeTree, AggregatingMergeTree, SummingMergeTree and more |
| Data lakes | External catalogs for Hive, Iceberg, Hudi and Delta Lake | `iceberg` and `deltaLake` table functions; REST, Glue and Unity catalogs |
| Licence | Apache 2.0 (Linux Foundation project) | Apache 2.0 |
| GitHub stars (19 Dec 2026) | About 12.4k | About 51.6k |

## Architecture

StarRocks splits work between frontend (FE) nodes and backends. In shared-nothing mode, backend (BE) nodes store data on local disks and run queries on it, which StarRocks recommends for the fastest queries. In shared-data mode, "data is stored in low-cost and reliable remote storage systems", and stateless compute nodes (CN) keep a local cache of hot data, so compute and storage scale separately.

Self-hosted ClickHouse servers store data on their own disks. You scale out with shards, which split the data across hosts and run each query on every shard in parallel, and replicas, which add copies for fault tolerance. ClickHouse Cloud moves storage to object storage and lets several compute groups share it, which is close to StarRocks' shared-data mode.

## Joins and query planning

Join handling is the most common reason teams compare StarRocks with ClickHouse.

StarRocks' cost-based optimiser estimates the cost of each operator and picks the cheapest plan from "tens of thousands of execution plans". It's on by default from version 1.19. StarRocks lists join reordering and strategy selection for distributed joins among its optimiser features, and its materialized views can rewrite matching queries automatically.

ClickHouse has improved here too. Its docs say "Multi-table JOIN reordering and optimizer use of available statistics are enabled by default since 25.12." Its best-practice guide still recommends denormalising when tables change rarely, and using dictionaries for repeated key-value lookups instead of a join. In practice, ClickHouse schemas tend to be wide event tables with a few dimension lookups, while StarRocks is more often used on star and snowflake schemas.

## Updates and real-time data

StarRocks' Primary Key table is built for change data. When a row arrives with an existing primary key, it replaces the old row, using a delete-plus-insert strategy, and deletes find rows through the primary key index. StarRocks' docs describe feeding database binlogs through Flink CDC into these tables. The Unique Key and Aggregate tables merge row versions at read time instead.

ClickHouse is built around appends. Inserts create new parts that merge in the background. For changing rows, `ReplacingMergeTree` keeps the newest version per sort key. Lightweight `DELETE` marks rows with a hidden column, and lightweight `UPDATE` (in beta) writes patch parts that queries apply straight away. ClickHouse's docs say lightweight updates are designed for about 10% of a table or less, so a table that's mostly upserts fits StarRocks' model more naturally.

## When to choose StarRocks

- Your queries join several large, normalised tables, and you don't want to denormalise them.
- Rows change often, for example CDC from an OLTP database, and you want primary key upserts.
- You want to query Hive, Iceberg, Hudi or Delta Lake tables in place through one engine.
- Your tools already speak MySQL, and you want MySQL-compatible SQL as well as the wire protocol.

## When to choose ClickHouse

- Your data is events, logs, metrics or traces, appended and aggregated far more often than edited.
- You want the larger ecosystem: about four times as many GitHub stars, plus ClickHouse Cloud and [several other managed services](/blog/managed-clickhouse-services-compared).
- You need ClickHouse's analytical functions, such as `uniq`, the `quantile` family, `LIMIT n BY`, `ASOF` joins and array functions.
- Your team will denormalise into wide tables sorted for the main query patterns.

## Working with ClickHouse from application code

If you pick ClickHouse, hypequery gives your application typed ClickHouse queries in [TypeScript](/clickhouse-typescript) and [Python](/clickhouse-python), generated from your schema. Its [semantic layer](/clickhouse-semantic-layer) defines metrics once for APIs, dashboards and [AI agents over MCP](/clickhouse-mcp).

For other comparisons, see [ClickHouse alternatives](/blog/clickhouse-alternatives), [ClickHouse vs DuckDB](/blog/clickhouse-vs-duckdb) and [ClickHouse vs PostgreSQL](/blog/clickhouse-vs-postgres).

## Sources

All read on 19 December 2026.

- StarRocks: [introduction](https://docs.starrocks.io/docs/introduction/), [architecture](https://docs.starrocks.io/docs/introduction/Architecture/), [features](https://docs.starrocks.io/docs/introduction/Features/), [cost-based optimizer](https://docs.starrocks.io/docs/using_starrocks/Cost_based_optimizer/), [Primary Key table](https://docs.starrocks.io/docs/table_design/table_types/primary_key_table/), [GitHub repository](https://github.com/StarRocks/starrocks) (licence, Linux Foundation, stars)
- ClickHouse: [introduction](https://clickhouse.com/docs/intro), [minimize and optimize JOINs](https://clickhouse.com/docs/best-practices/minimize-optimize-joins), [horizontal scaling](https://clickhouse.com/docs/architecture/horizontal-scaling), [Cloud architecture](https://clickhouse.com/docs/cloud/reference/architecture), [UPDATE](https://clickhouse.com/docs/sql-reference/statements/update), [DELETE](https://clickhouse.com/docs/sql-reference/statements/delete), [iceberg](https://clickhouse.com/docs/sql-reference/table-functions/iceberg) and [deltaLake](https://clickhouse.com/docs/sql-reference/table-functions/deltalake) table functions, [interfaces](https://clickhouse.com/docs/interfaces/overview), [company story](https://clickhouse.com/company/our-story), [GitHub repository](https://github.com/ClickHouse/ClickHouse) (licence, stars)
