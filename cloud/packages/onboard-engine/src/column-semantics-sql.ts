import { quoteTable } from "./table-ref";
import type { BaseMeasure } from "./contract-versions";
import { measureRowsFrom } from "./measure-checks";
import { tableRead } from "./measure-check-sql";
import { resolveFieldColumn, type DiscoveredColumn, type DiscoveredTable } from "./introspection";
import { quoteSampleIdentifier as quote, sampleWhere, type SampleScope } from "./bounded-sample";
import { samplePatterns } from "./sample-policy";
import {
  COLUMN_SEMANTICS_LIMITS,
  type Dataset,
  type SemanticGroup,
} from "./column-semantics-types";

export function enumLabels(type: string) {
  if (!/^Enum(?:8|16)\(/.test(type)) return undefined;
  const values = [...type.matchAll(/'((?:\\.|[^'\\])*)'\s*=\s*(-?\d+)/g)];
  if (!values.length || values.length > 1000) return undefined;
  const labels = Object.fromEntries(
    values.map((match) => [match[2]!, match[1]!.replace(/\\(['\\])/g, "$1")]),
  );
  return Object.values(labels).some((value) => samplePatterns(value).length || value.length > 80)
    ? undefined
    : labels;
}

export function groupingSql(
  table: DiscoveredTable,
  column: DiscoveredColumn,
  scope: SampleScope,
  dataset?: Dataset,
  measure?: BaseMeasure,
) {
  let expression = "count()";
  let populated = "count()";
  let columns = [column.name];
  let from = quoteTable(table.name);
  let partition = sampleWhere(scope);
  if (dataset && measure) {
    if (samplePatterns(JSON.stringify(measure.filters)).length)
      throw new Error("Sensitive fixed-filter criteria are not retained in dictionary proof.");
    const value = resolveFieldColumn(dataset, measure.field);
    if (
      !value ||
      !table.columns.some((item) => item.name === value && item.supported) ||
      measure.sql
    )
      throw new Error("Unsupported measure field.");
    columns.push(value);
    const operations: Record<string, string> = {
      sum: "sum",
      count: "count",
      countDistinct: "uniqExact",
      avg: "avg",
      min: "min",
      max: "max",
    };
    const aggregate = operations[measure.aggregation];
    if (!aggregate) throw new Error("Unsupported aggregation.");
    expression =
      measure.aggregation === "countDistinct"
        ? `COUNT(DISTINCT ${quote(value)})`
        : `${aggregate}(${quote(value)})`;
    populated = `count(${quote(value)})`;
    // A dataset that serves current rows is read as the measure verifier reads
    // it: FINAL plus the deletion or sign filter. Raw rows would count an old
    // version's currency the measure never sees. The filters join this query's
    // own WHERE rather than a SELECT * subquery, which would drop ALIAS and
    // MATERIALIZED columns. tableRead refuses an engine it can't resolve.
    if (dataset.rowResolution) {
      const read = tableRead(table, true);
      from = read.from;
      partition = [partition, ...read.filters].join(" AND ");
    }
    from = measureRowsFrom(dataset, measure, from);
  }
  columns = [...new Set(columns)];
  return `SELECT toString(sum(n)) AS sampled_rows, toString(count()) AS sampled_distinct, groupArray(${COLUMN_SEMANTICS_LIMITS.values + 1})(tuple(v,toString(n),toString(measured),toString(populated))) AS groups FROM (SELECT toString(${quote(column.name)}) AS v, count() AS n, ${expression} AS measured, ${populated} AS populated FROM (SELECT ${columns.map(quote).join(", ")} FROM ${from} ${measure?.filters.length ? "AND" : "WHERE"} ${partition} LIMIT ${COLUMN_SEMANTICS_LIMITS.rows}) GROUP BY v ORDER BY n DESC, v ASC) FORMAT JSONEachRow`;
}

export function variants(groups: SemanticGroup[]) {
  const clusters = new Map<string, string[]>();
  for (const { value } of groups) {
    if (value === null) continue;
    const key = value.normalize("NFKC").trim().toLowerCase();
    clusters.set(key, [...(clusters.get(key) ?? []), value]);
  }
  return [...clusters.values()].filter((items) => items.length > 1);
}

export function parseGroups(body: string) {
  const lines = body.trim().split("\n");
  if (lines.length !== 1) throw new Error("Incomplete result.");
  const row = JSON.parse(lines[0]!) as {
    sampled_rows: unknown;
    sampled_distinct: unknown;
    groups: unknown;
  };
  const sampledRows = Number(row.sampled_rows),
    sampledDistinct = Number(row.sampled_distinct);
  if (
    !Number.isSafeInteger(sampledRows) ||
    sampledRows < 0 ||
    sampledRows > COLUMN_SEMANTICS_LIMITS.rows ||
    !Number.isSafeInteger(sampledDistinct) ||
    sampledDistinct < 0 ||
    sampledDistinct > sampledRows ||
    !Array.isArray(row.groups) ||
    row.groups.length > COLUMN_SEMANTICS_LIMITS.values + 1
  )
    throw new Error("Invalid aggregate result.");
  const groups: SemanticGroup[] = row.groups.map((item) => {
    if (!Array.isArray(item) || item.length !== 4) throw new Error("Invalid group.");
    const [value, count, aggregate, population] = item;
    const populatedRows = Number(population);
    if (
      value !== null &&
      (typeof value !== "string" || value.length > 80 || samplePatterns(value).length)
    )
      throw new Error("Sensitive or unbounded values; dictionary suppressed.");
    const rows = Number(count);
    if (
      !Number.isSafeInteger(populatedRows) ||
      populatedRows < 0 ||
      populatedRows > rows ||
      !Number.isSafeInteger(rows) ||
      rows <= 0 ||
      rows > sampledRows ||
      typeof aggregate !== "string" ||
      aggregate.length > 512 ||
      !/^-?(?:\d+(?:\.\d+)?)(?:e[+-]?\d+)?$/i.test(aggregate)
    )
      throw new Error("Invalid aggregate value.");
    return {
      value,
      rows,
      populatedRows,
      aggregate,
      rowSharePercent: sampledRows ? (100 * rows) / sampledRows : 0,
    };
  });
  if (
    groups.reduce((total, item) => total + item.rows, 0) > sampledRows ||
    new Set(groups.map((item) => item.value)).size !== groups.length
  )
    throw new Error("Invalid group coverage.");
  if (
    sampledDistinct <= COLUMN_SEMANTICS_LIMITS.values &&
    (groups.length !== sampledDistinct ||
      groups.reduce((total, item) => total + item.rows, 0) !== sampledRows)
  )
    throw new Error("Missing groups.");
  return {
    groups: groups.slice(0, COLUMN_SEMANTICS_LIMITS.values),
    sampledRows,
    sampledDistinct,
    truncated: sampledDistinct > COLUMN_SEMANTICS_LIMITS.values,
  };
}

/** The most distinct currencies any one tenant has in a bounded sample; tenant values stay in ClickHouse. */
export function tenantCurrencySql(
  table: DiscoveredTable,
  column: DiscoveredColumn,
  tenant: string,
  scope: SampleScope,
) {
  return `SELECT toString(sum(n)) AS sampled_rows, toString(count()) AS tenants, toString(max(c)) AS max_distinct FROM (SELECT t, count() AS n, uniqExact(v) AS c FROM (SELECT ${quote(tenant)} AS t, ${quote(column.name)} AS v FROM ${quoteTable(table.name)} WHERE ${sampleWhere(scope)} LIMIT ${COLUMN_SEMANTICS_LIMITS.rows}) WHERE isNotNull(t) GROUP BY t) FORMAT JSONEachRow`;
}

export function parseTenantCurrency(body: string) {
  const lines = body.trim().split("\n");
  if (lines.length !== 1) throw new Error("Incomplete result.");
  const row = JSON.parse(lines[0]!) as Record<string, unknown>;
  const [sampledRows, tenants, maxDistinct] = [row.sampled_rows, row.tenants, row.max_distinct].map(
    Number,
  ) as [number, number, number];
  if (
    ![sampledRows, tenants, maxDistinct].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    sampledRows > COLUMN_SEMANTICS_LIMITS.rows ||
    tenants > sampledRows ||
    maxDistinct > sampledRows
  )
    throw new Error("Invalid tenant result.");
  return { sampledRows, tenants, maxDistinct };
}
