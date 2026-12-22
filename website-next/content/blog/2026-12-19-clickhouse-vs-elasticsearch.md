---
title: "ClickHouse vs Elasticsearch: Logs, Search and Analytics"
description: "ClickHouse vs Elasticsearch compared on data model, full-text search, aggregations, query languages and licences, for logs and analytics workloads."
seoTitle: "ClickHouse vs Elasticsearch for Logs and Search"
seoDescription: "ClickHouse vs Elasticsearch: relevance search vs SQL analytics, text indexes, JSON and mappings, query languages, licences, and which to use for logs."
pubDate: 2026-12-19
heroImage: ""
slug: clickhouse-vs-elasticsearch
status: published
tags:
  - ClickHouse
  - Elasticsearch
---

Choose Elasticsearch when the job is search, such as ranking documents by relevance, fuzzy matching, autocomplete, or a search box over products or support articles. Choose ClickHouse when the job is analytics, such as counting, grouping and aggregating logs, events, traces or metrics, often billions of rows, with SQL. Logs and observability sit between the two. Most queries filter by time and service and then aggregate, which suits ClickHouse, and some need ranked text search, which suits Elasticsearch.

Every Elasticsearch claim below was checked on elastic.co on 19 December 2026, and every ClickHouse claim on clickhouse.com the same day. We haven't run a benchmark for this page, so it has no speed or storage numbers.

## Quick answers

### Is ClickHouse better than Elasticsearch for logs?

For log analytics (error rates per service, latency percentiles, top endpoints over days or weeks), ClickHouse is a strong fit. It stores each column compressed and aggregates with SQL. ClickHouse ships ClickStack, "an open-source observability platform" built on ClickHouse with a UI and an OpenTelemetry collector for logs, traces and metrics. Elasticsearch is built for log search that depends on relevance ranking or fuzzy matches.

### Can ClickHouse do full-text search?

Yes, with limits. ClickHouse's text index is generally available from version 26.2. It tokenises a column and speeds up functions such as `hasAnyTokens`, `hasAllTokens`, `hasPhrase` and, under some conditions, `LIKE`. It filters rows that match. It doesn't rank results by relevance the way Elasticsearch's default BM25 scoring does.

### Does Elasticsearch support SQL?

Yes. Elasticsearch SQL offers "a powerful yet lightweight SQL interface to Elasticsearch" over REST, the command line or JDBC, and its docs say sub-selects are "supported to a small degree". Elastic's newer language is ES|QL, "a piped query language for filtering, transforming, and analyzing data". ClickHouse uses SQL as its main language.

### Is Elasticsearch open source?

Elasticsearch source code is available under SSPL 1.0, AGPLv3 and the Elastic License v2, and users choose which to apply. Elastic's licensing FAQ says official releases remain under the Elastic License. ClickHouse is Apache 2.0.

## ClickHouse vs Elasticsearch at a glance

| | Elasticsearch | ClickHouse |
| --- | --- | --- |
| Built for | Search and relevance ranking over JSON documents | Analytical SQL over large tables (OLAP) |
| Data model | JSON documents in indices, with a mapping per index | Typed columns in tables; a `JSON` type that splits paths into sub-columns |
| Schema | Dynamic mapping adds new fields automatically | Declared columns; the `JSON` type for semi-structured data, production-ready from 25.3 |
| Text search | Full-text queries with BM25 relevance scoring by default | Text index (GA from 26.2) for token and phrase filters, no relevance score |
| Aggregations | Aggregations in Query DSL (metric, bucket, pipeline), Elasticsearch SQL and ES\|QL | SQL with a large function library: `uniq`, quantiles, `LIMIT n BY`, window functions |
| Freshness | Near real-time: a refresh, every second by default for active indices, makes new documents searchable | A single `INSERT` into one partition "succeeds or is rejected as a whole" |
| Scaling | Indices split into primary shards, with replica shards for redundancy and reads | Shards split data across hosts, replicas add copies |
| Observability stack | Elastic's own stack, including Kibana | ClickStack: ClickHouse, a UI and an OpenTelemetry collector |
| Licence | SSPL 1.0, AGPLv3 or Elastic License v2 for source; releases under the Elastic License | Apache 2.0 |

## Data model and schemas

Elasticsearch "serializes data as JSON documents" and stores them in indices. Each index has a mapping that defines each field's type, and dynamic mapping lets you index a document without defining its fields first, because Elasticsearch adds new fields as they appear. Indices are split into shards spread across the cluster, and every document lives in exactly one primary shard.

ClickHouse tables have declared columns, stored separately and compressed, and sorted by an `ORDER BY` key. For logs with changing attributes, the `JSON` type splits each JSON path into its own sub-column, so a query reading one attribute reads only that sub-column. ClickHouse's docs call it production ready from version 25.3.

The trade-off is flexibility against structure. Elasticsearch accepts whatever arrives, and ClickHouse rewards you for deciding which fields are columns and how the table is sorted.

## Search vs analytics

Elasticsearch's strength is relevance. Its default similarity is BM25, so a search for "payment timeout" returns the best-matching documents first, with phrase, proximity and fuzzy matches. Analysers tokenise and normalise text, for example lowercasing or stemming, so similar terms match.

ClickHouse's strength is aggregation. A query such as "p95 latency per service per minute over the last week" reads three columns, sorted by time, and aggregates them across all cores. Since 26.2, the text index means ClickHouse can also filter log lines by tokens and phrases quickly. Many teams use it for "find the logs containing this request ID or error string", which doesn't need ranking.

## Query languages

Elasticsearch offers Query DSL, "a full-featured JSON-style query language", Elasticsearch SQL, and ES|QL, a piped language available through the `_query` endpoint and in Kibana. ClickHouse uses SQL throughout, so the same queries work in its client, BI tools, application code and AI agents, and you can join log data with other tables.

## When to choose Elasticsearch

- You're building a search experience, such as product search, document search, autocomplete or relevance-ranked results.
- You need fuzzy matching, stemming and other text analysis, or relevance tuning.
- Documents arrive with unpredictable fields, and you want dynamic mapping to handle them.
- Your team already runs the Elastic stack and Kibana dashboards.

## When to choose ClickHouse

- The workload is aggregations over logs, events, metrics or traces, such as rates, percentiles, top N and trends.
- Log volume is large, and most queries read a few fields across many rows, which suits per-column storage.
- You want SQL, and the ability to join logs with business data.
- You want an Apache 2.0 licence, or an OpenTelemetry-based stack in ClickStack.

## Using ClickHouse from application code

If ClickHouse serves analytics to your users or your own tools, hypequery gives you typed ClickHouse queries in [TypeScript](/clickhouse-typescript) and [Python](/clickhouse-python). Its [semantic layer](/clickhouse-semantic-layer) defines metrics once for APIs, dashboards and [AI agents over MCP](/clickhouse-mcp). For an audit-log design on ClickHouse, see [ClickHouse audit logs](/clickhouse-audit-log).

For other comparisons, see [ClickHouse alternatives](/blog/clickhouse-alternatives), [ClickHouse vs PostgreSQL](/blog/clickhouse-vs-postgres) and [ClickHouse vs DuckDB](/blog/clickhouse-vs-duckdb).

## Sources

All read on 19 December 2026.

- Elasticsearch: [index basics](https://www.elastic.co/docs/manage-data/data-store/index-basics), [near real-time search](https://www.elastic.co/docs/manage-data/data-store/near-real-time-search), [dynamic mapping](https://www.elastic.co/docs/manage-data/data-store/mapping/dynamic-mapping), [similarity](https://www.elastic.co/docs/reference/elasticsearch/index-settings/similarity) (BM25 default), [Elasticsearch SQL](https://www.elastic.co/docs/explore-analyze/query-filter/languages/sql), [SQL limitations](https://www.elastic.co/docs/reference/query-languages/sql/sql-limitations), [ES|QL](https://www.elastic.co/docs/explore-analyze/query-filter/languages/esql), [Query DSL](https://www.elastic.co/docs/explore-analyze/query-filter/languages/querydsl), [text analysis](https://www.elastic.co/docs/manage-data/data-store/text-analysis), [licensing FAQ](https://www.elastic.co/pricing/faq/licensing)
- ClickHouse: [introduction](https://clickhouse.com/docs/intro), [text indexes](https://clickhouse.com/docs/engines/table-engines/mergetree-family/invertedindexes), [JSON type](https://clickhouse.com/docs/sql-reference/data-types/newjson), [ClickStack](https://clickhouse.com/docs/use-cases/observability/clickstack/overview), [horizontal scaling](https://clickhouse.com/docs/architecture/horizontal-scaling), [transactional guarantees](https://clickhouse.com/docs/guides/developer/transactional), [GitHub repository](https://github.com/ClickHouse/ClickHouse) (licence)
