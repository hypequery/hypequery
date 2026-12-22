import type { ProtocolExpression } from "@hypequery/protocol";
import { datasetAllowedFilters, type BaseMeasure } from "./contract-versions";
import { grainKeyColumns } from "./bounded-sample";
import {
  resolveFieldColumn,
  SAFE_IDENTIFIER,
  type DiscoveredSchema,
  type DiscoveredTable,
} from "./introspection";
import { Dataset, MEASURE_CHECK_LIMITS, NoVerifierError } from "./measure-check-types";
import { ownIdColumn } from "./row-identity";
import { quoteTable } from "./table-ref";

/** A table or source, qualified when it isn't in the default database (decision 0018). */
export const quoteTableName = (source: string) =>
  quoteTable(source, () => new NoVerifierError("Unsupported identifier."));

export function quote(name: string) {
  if (!SAFE_IDENTIFIER.test(name)) throw new NoVerifierError("Unsupported identifier.");
  return `\`${name}\``;
}

export function field(dataset: Dataset, name: string) {
  const column = resolveFieldColumn(dataset, name);
  if (!column) throw new NoVerifierError("Computed fields need a separate verifier.");
  return quote(column);
}

export function literal(value: unknown): string {
  if (typeof value === "string")
    return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new NoVerifierError("Unsupported literal.");
}

function predicate(dataset: Dataset, expression: ProtocolExpression, alias = "") {
  if (expression.kind !== "comparison" || expression.left.kind !== "reference")
    throw new NoVerifierError("Unsupported fixed filter.");
  const reference = expression.left.name;
  const definition = datasetAllowedFilters(dataset).find(
    (item) => String(item.name) === String(reference),
  );
  const column = `${alias}${field(dataset, definition?.field ?? reference)}`;
  // Null checks have no right side (RFC 0023).
  if (!("right" in expression))
    return `${column} ${expression.operator === "isNull" ? "IS NULL" : "IS NOT NULL"}`;
  if (expression.right.kind !== "literal") throw new NoVerifierError("Unsupported fixed filter.");
  const operators: Record<string, string> = {
    eq: "=",
    neq: "!=",
    gt: ">",
    gte: ">=",
    lt: "<",
    lte: "<=",
  };
  const operator = operators[expression.operator];
  if (operator) return `${column} ${operator} ${literal(expression.right.value)}`;
  if (expression.operator === "in" || expression.operator === "notIn") {
    const tag = expression.right.value as {
      $hypequery?: { type?: string; values?: unknown[] };
    } | null;
    const values = tag?.$hypequery?.type === "array" ? tag.$hypequery.values : undefined;
    if (!values?.length || values.length > 100)
      throw new NoVerifierError("Unsupported set filter.");
    return `${column} ${expression.operator === "in" ? "IN" : "NOT IN"} (${values.map(literal).join(", ")})`;
  }
  throw new NoVerifierError("Unsupported filter operator.");
}

/**
 * The rows a measure counts: its fixed filters and a value in its field. A
 * sample's boundary is taken among these rows, so a measure on a few
 * rows of a table (`nps_group = 'promoter'`) samples rows it counts.
 */
export function countedRows(dataset: Dataset, measure: BaseMeasure): string {
  return [
    ...measure.filters.map((item) => `(${predicate(dataset, item)})`),
    `isNotNull(${field(dataset, measure.field)})`,
  ].join(" AND ");
}

export function measureRowsFrom(dataset: Dataset, measure: BaseMeasure, from: string, alias = "") {
  return `${from}${measure.filters.length ? ` WHERE ${measure.filters.map((item) => `(${predicate(dataset, item, alias)})`).join(" AND ")}` : ""}`;
}

function aggregate(dataset: Dataset, measure: BaseMeasure, alias = "") {
  if (measure.sql) throw new NoVerifierError("SQL measures need a separate verifier.");
  const column = `${alias}${field(dataset, measure.field)}`;
  switch (measure.aggregation) {
    case "sum":
      return `sum(${column})`;
    case "count":
      return `count(${column})`;
    case "countDistinct":
      return `COUNT(DISTINCT ${column})`;
    case "avg":
      // An empty input averages to nan; 0 lets the empty-source rule apply instead.
      return `if(count(${column}) = 0, 0, avg(${column}))`;
    case "min":
      return `min(${column})`;
    case "max":
      return `max(${column})`;
    case "merge":
      // A merge measure finalizes its column's stored states with that function's Merge.
      if (!measure.stateFunction || !/^[A-Za-z0-9]+$/.test(measure.stateFunction))
        throw new NoVerifierError("This merge measure has no state function to check.");
      return `${measure.stateFunction}Merge(${column})`;
    default:
      throw new NoVerifierError("This aggregation has no independent route.");
  }
}

/**
 * The same rows for every route: rows up to the key of the `sampleRows`-th row in
 * sort-key order, ties and every version of each key included. The boundary is computed
 * once in a WITH clause; the expanded comparison lets the primary index prune. It is
 * the `sampleRows`-th row the measure counts (`counted`): every row up to it is
 * still read by both routes, so the sample holds rows the measure sees.
 */
export type Sample = { with: string; predicate: string };

export function sampleOf(
  table: DiscoveredTable,
  tenant?: string,
  counted?: string,
): Sample | undefined {
  const keys = grainKeyColumns(table).map(quote);
  if (!keys.length) return undefined;
  // Within one tenant, the sample is that tenant's first rows.
  const where = [tenant, counted].filter(Boolean);
  const name = where.length
    ? `${quoteTableName(table.name)} WHERE ${where.join(" AND ")}`
    : quoteTableName(table.name);
  const rows = MEASURE_CHECK_LIMITS.sampleRows;
  const below = keys.map((key, index) =>
    [
      ...keys.slice(0, index).map((previous, at) => `${previous} = hq_b.${at + 1}`),
      `${key} ${index === keys.length - 1 ? "<=" : "<"} hq_b.${index + 1}`,
    ].join(" AND "),
  );
  // A table no larger than the sample has no `sampleRows`-th row. A scalar subquery with
  // no row is an error before ClickHouse 26 (a Tuple can't be Nullable), so `any()` always
  // returns one row: the boundary key, or a default tuple that `hq_all` makes irrelevant.
  // The same ordered read says whether there was a boundary: no `sampleRows`-th
  // counted row means every counted row is in the sample. A separate count of the rows
  // would read the whole table when the filter isn't on the sorting key.
  return {
    with: `WITH (SELECT tuple(any(hq_k), count()) FROM (SELECT tuple(${keys.join(", ")}) AS hq_k FROM ${name} ORDER BY ${keys.join(", ")} LIMIT 1 OFFSET ${rows - 1})) AS hq_s, hq_s.1 AS hq_b, hq_s.2 = 0 AS hq_all`,
    predicate: `(hq_all OR ${below.map((clause) => `(${clause})`).join(" OR ")})`,
  };
}

/**
 * How a table is read: the table, with FINAL when `resolved` and its engine
 * resolves rows, and the deletion or sign filter FINAL needs. Callers put the
 * filters in their own WHERE, so the query can name ALIAS and MATERIALIZED
 * columns, which `SELECT *` leaves out.
 */
export function tableRead(table: DiscoveredTable, resolved: boolean) {
  const family =
    table.engineMetadata?.family ?? table.engine?.replace(/^(?:Shared|Replicated)/, "");
  if (
    ![
      "MergeTree",
      "ReplacingMergeTree",
      "CollapsingMergeTree",
      "VersionedCollapsingMergeTree",
      // Stored states: the plan checks only merge measures here, which FINAL can't change.
      "AggregatingMergeTree",
    ].includes(family ?? "")
  )
    throw new NoVerifierError("This table's engine has no independent route.");
  const final = resolved && family !== "MergeTree";
  const deleted = final ? table.engineMetadata?.deletedColumn : undefined;
  const sign = final && !deleted ? table.engineMetadata?.signColumn : undefined;
  return {
    from: `${quoteTableName(table.name)}${final ? " FINAL" : ""}`,
    filters: [
      ...(deleted ? [`${quote(deleted)} = 0`] : []),
      ...(sign ? [`${quote(sign)} = 1`] : []),
    ],
  };
}

export function source(
  schema: DiscoveredSchema,
  dataset: Dataset,
  resolved: boolean,
  sample?: Sample,
  /** The executor's tenant filter, applied to this dataset's own rows. */
  tenant?: string,
) {
  const table = schema.tables.find((item) => item.name === dataset.source && item.supported);
  if (!table) throw new Error("Source was not discovered.");
  const read = tableRead(table, resolved);
  const where = [
    ...(tenant ? [tenant] : []),
    ...(sample ? [sample.predicate] : []),
    ...read.filters,
  ];
  return {
    text: where.length ? `(SELECT * FROM ${read.from} WHERE ${where.join(" AND ")})` : read.from,
    table,
  };
}

/**
 * M1 for a dataset read as current rows: the latest version of each key,
 * rebuilt without FINAL, then the deletion and tenant filters, which the
 * executor applies after FINAL too. Only a ReplacingMergeTree with a version
 * column has such a route; FINAL is the only reader of the others.
 */
export function latestRows(
  schema: DiscoveredSchema,
  dataset: Dataset,
  sample?: Sample,
  tenant?: string,
) {
  const table = schema.tables.find((item) => item.name === dataset.source && item.supported);
  if (!table) throw new Error("Source was not discovered.");
  const version = table.engineMetadata?.versionColumn;
  const keys = grainKeyColumns(table).map(quote);
  const policy = dataset.rowResolution;
  // The rebuild needs the engine's rules: a replacing table and its deletion column.
  if (!policy || !("engine" in policy) || policy.engine !== "replacing" || !version || !keys.length)
    throw new NoVerifierError(
      "Without a version column, only FINAL can pick the current row; there is no independent route.",
    );
  const name = quoteTableName(table.name);
  const within = sample ? ` WHERE ${sample.predicate}` : "";
  const latest = `SELECT * FROM ${name}${within ? `${within} AND` : " WHERE"} (${keys.join(", ")}, ${quote(version)}) IN (SELECT ${keys.join(", ")}, max(${quote(version)}) FROM ${name}${within} GROUP BY ${keys.join(", ")})`;
  const deleted = policy.deletedColumn;
  const after = [...(deleted ? [`${quote(deleted)} = 0`] : []), ...(tenant ? [tenant] : [])];
  return after.length ? `(SELECT * FROM (${latest}) WHERE ${after.join(" AND ")})` : `(${latest})`;
}

export function total(dataset: Dataset, measure: BaseMeasure, from: string, alias = "") {
  return `SELECT toString(${aggregate(dataset, measure, alias)}) AS value, toString(count()) AS rows, toString(count(${alias}${field(dataset, measure.field)})) AS populated FROM ${measureRowsFrom(dataset, measure, from, alias)}`;
}

export function pair(primary: string, secondary: string, extra = "", sample?: Sample) {
  return `${sample ? `${sample.with} ` : ""}SELECT p.value AS primary_value, s.value AS secondary_value, p.rows AS primary_rows, s.rows AS secondary_rows, p.populated AS populated, ${sample ? "toUInt8(hq_all)" : "1"} AS complete${extra} FROM (${primary}) AS p CROSS JOIN (${secondary}) AS s FORMAT JSONEachRow`;
}

/** A separately formulated grouping route; never calls a semantic compiler twice. */
export function independent(
  dataset: Dataset,
  measure: BaseMeasure,
  from: string,
  table?: DiscoveredTable,
) {
  const column = field(dataset, measure.field);
  const input = measureRowsFrom(dataset, measure, from);
  const where = [
    ...measure.filters.map((item) => `(${predicate(dataset, item)})`),
    `isNotNull(${column})`,
  ].join(" AND ");
  if (measure.aggregation === "countDistinct")
    return {
      sql: `SELECT toString(count()) AS value, toString(count()) AS rows FROM (SELECT DISTINCT ${column} FROM ${from} WHERE ${where})`,
      extra: "",
    };
  // A count of the table's own ids counts records: a repeated id (a retried event) fails.
  if (
    measure.aggregation === "count" &&
    table &&
    resolveFieldColumn(dataset, measure.field) === ownIdColumn(table)
  )
    return {
      sql: `SELECT toString(uniqExact(${column})) AS value, toString(count()) AS rows FROM ${from} WHERE ${where}`,
      extra: "",
      idColumn: resolveFieldColumn(dataset, measure.field)!,
    };
  // Counts the populated rows themselves rather than aggregating a column.
  if (measure.aggregation === "count")
    return {
      sql: `SELECT toString(count()) AS value, toString(count()) AS rows FROM (SELECT ${column} FROM ${from} WHERE ${where})`,
      extra: "",
    };
  // In Float64: sum/count over a Decimal stays Decimal and truncates, unlike avg.
  if (measure.aggregation === "avg")
    return {
      sql: `SELECT toString(if(count(${column}) = 0, 0, toFloat64(sum(${column})) / count(${column}))) AS value, toString(count()) AS rows FROM ${input}`,
      extra: "",
    };
  // The extreme row found by ordering, not by the min/max aggregate.
  if (measure.aggregation === "min" || measure.aggregation === "max")
    return {
      sql: `SELECT toString(any(${column})) AS value, toString(count()) AS rows FROM (SELECT ${column} FROM ${from} WHERE ${where} ORDER BY ${column} ${measure.aggregation === "max" ? "DESC" : "ASC"} LIMIT 1)`,
      extra: "",
    };
  // Subtotals over hash buckets of whole rows, independent of how the table is stored.
  // One bucket is not independent evidence. The caller checks `parts >= 2`.
  if (measure.aggregation === "sum")
    return {
      sql: `SELECT toString(sum(part_total)) AS value, toString(sum(part_rows)) AS rows, count() AS parts FROM (SELECT cityHash64(*) % 8 AS hq_bucket, sum(${column}) AS part_total, count() AS part_rows FROM ${input} GROUP BY hq_bucket)`,
      extra: ", s.parts AS parts",
    };
  throw new NoVerifierError("No independent second route is implemented for this measure.");
}
