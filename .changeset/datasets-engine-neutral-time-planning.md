---
"@hypequery/datasets": minor
---

Plan time measures through engine-neutral SQL rules, so a datasets engine other than ClickHouse can run trailing, toDate, cumulative and shift measures. Time filters can compare the converted bound instead of the converted column, which keeps Postgres indexes usable. Planner identifiers are quoted through the dialect. ClickHouse SQL is unchanged.

Consumer-breaking: `DatasetSqlDialectRules` (from `@hypequery/datasets/internal`) replaces `rowElement` with `isolateColumns` / `isolatedColumn` / `isolatedColumnProbe`, makes `asofLeftJoin` a method, adds a `kept` argument to `selectAllExcept` and a canonical `timezone` argument to `timezoneOf`, and adds the required members `periodValue`, `booleanLiteral`, `derivedTable`, `selectWithAliasReferences` and `columnReference`. `QueryBuilderLike` gains the optional `whereConverted` and the rules the optional `queryTimeValue` (additive). Migration: dialects built with `defineDatasetSqlDialectRules` must implement the new members, and spread `clickhouseDatasetSqlDialect` for anything they do not override. Hooks passed as a public `DatasetSqlDialect` are completed from the ClickHouse rules and need no change.
