import type { QueryFilter, TileFilter } from "@/lib/analyses/document";
import type { QueryOutcome } from "@/lib/analyses/run-query";
import type { RuntimeQuery, TileRunQuery } from "./tile-runner";

/**
 * A small semantic dataset in memory, for testing the tile planner against
 * exact answers: it groups, aggregates, filters, orders and pages the way the
 * gateway's dataset endpoint does, and records every query it ran.
 */

type Row = Record<string, unknown>;
type Grain = NonNullable<RuntimeQuery["by"]>;

export type MemoryMeasure =
  | { readonly kind: "sum"; readonly field: string }
  | { readonly kind: "count" }
  | { readonly kind: "avg"; readonly field: string }
  | { readonly kind: "distinct"; readonly field: string }
  /** One row's value: `field` where `by` is greatest, like ClickHouse's `argMax`. */
  | { readonly kind: "argMax"; readonly field: string; readonly by: string };

export type MemoryDataset = {
  readonly rows: readonly Row[];
  readonly measures: Readonly<Record<string, MemoryMeasure>>;
  /** Filter names to the field each reads; a field's own name always works. */
  readonly filters?: Readonly<Record<string, string>>;
  /** The time field `by` groups on. */
  readonly time?: string;
  /** Rows a query may return before the gateway refuses it. */
  readonly maxRows?: number;
};

export function periodOf(value: unknown, grain: Grain) {
  const date = new Date(String(value));
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const at = (year: number, month: number, day: number) =>
    new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
  if (grain === "year") return at(y, 0, 1);
  if (grain === "quarter") return at(y, m - (m % 3), 1);
  if (grain === "month") return at(y, m, 1);
  if (grain === "week") {
    const day = (date.getUTCDay() + 6) % 7;
    return at(y, m, date.getUTCDate() - day);
  }
  return at(y, m, date.getUTCDate());
}

function valuesOf(filter: TileFilter): unknown[] {
  if (!("right" in filter)) return [];
  const value = filter.right.value;
  return value !== null && typeof value === "object" && "$hypequery" in value
    ? [...value.$hypequery.values]
    : [value];
}

function matches(row: Row, filter: QueryFilter, dataset: MemoryDataset): boolean {
  if (filter.kind === "logical") {
    if (filter.operator === "not") return !matches(row, filter.operand, dataset);
    const results = filter.operands.map((operand) => matches(row, operand, dataset));
    return filter.operator === "and" ? results.every(Boolean) : results.some(Boolean);
  }
  const name = filter.left.name;
  const field = dataset.filters?.[name] ?? name;
  const actual = row[field];
  const [first] = valuesOf(filter);
  switch (filter.operator) {
    case "eq":
      return actual === first;
    case "neq":
      return actual !== first;
    case "in":
      return valuesOf(filter).includes(actual);
    case "notIn":
      return !valuesOf(filter).includes(actual);
    case "gte":
      return String(actual) >= String(first);
    case "lt":
      return String(actual) < String(first);
    case "gt":
      return String(actual) > String(first);
    case "lte":
      return String(actual) <= String(first);
    case "like":
      return String(actual).toLowerCase().includes(String(first).replaceAll("%", "").toLowerCase());
    case "isNull":
      return actual === null || actual === undefined;
    case "isNotNull":
      return actual !== null && actual !== undefined;
    default:
      throw new Error(`Unsupported operator ${filter.operator}`);
  }
}

type Having = NonNullable<RuntimeQuery["having"]>[number];

function passes(row: Row, condition: Having) {
  const actual = Number(row[condition.measure]);
  const value = condition.value;
  switch (condition.operator) {
    case "eq":
      return actual === value;
    case "neq":
      return actual !== value;
    case "gt":
      return actual > Number(value);
    case "gte":
      return actual >= Number(value);
    case "lt":
      return actual < Number(value);
    case "lte":
      return actual <= Number(value);
    case "between": {
      const [from, to] = value as readonly [number, number];
      return actual >= from && actual <= to;
    }
    case "in":
      return (value as readonly number[]).includes(actual);
    case "notIn":
      return !(value as readonly number[]).includes(actual);
  }
}

function aggregate(rows: readonly Row[], measure: MemoryMeasure) {
  if (measure.kind === "count") return rows.length;
  if (measure.kind === "distinct") return new Set(rows.map((row) => row[measure.field])).size;
  if (measure.kind === "argMax") {
    const { field, by } = measure;
    const latest = rows.reduce<Row | null>(
      (best, row) => (best === null || compare(row[by], best[by]) > 0 ? row : best),
      null,
    );
    return latest ? (latest[field] ?? null) : null;
  }
  const sum = rows.reduce((total, row) => total + Number(row[measure.field] ?? 0), 0);
  if (measure.kind === "sum") return sum;
  return rows.length ? sum / rows.length : null;
}

const compare = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));

/** Runs one dataset query in memory, as the gateway would answer it. */
export function runMemoryQuery(dataset: MemoryDataset, query: RuntimeQuery): QueryOutcome {
  const dimensions = query.dimensions ?? [];
  const measures = query.measures ?? [];
  for (const measure of measures)
    if (!dataset.measures[measure])
      return { ok: false, status: 400, message: `Unknown measure ${measure}` };
  // As Core does: a condition after grouping needs its measure selected.
  for (const condition of query.having ?? [])
    if (!measures.includes(condition.measure))
      return { ok: false, status: 400, message: `Having needs ${condition.measure} selected` };
  const kept = dataset.rows.filter((row) =>
    (query.filters ?? []).every((filter) => matches(row, filter, dataset)),
  );
  const keys = [...(query.by ? ["period"] : []), ...dimensions];
  const groups = new Map<string, { key: Row; rows: Row[] }>();
  for (const row of kept) {
    const key: Row = {};
    if (query.by) key.period = periodOf(row[dataset.time ?? "day"], query.by);
    for (const dimension of dimensions) key[dimension] = row[dimension];
    const id = JSON.stringify(keys.map((name) => key[name]));
    const group = groups.get(id) ?? { key, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  // No dimensions and no grain: one row over everything, as SQL aggregates.
  if (!keys.length && !groups.size) groups.set("[]", { key: {}, rows: [] });
  let rows: Row[] = [...groups.values()]
    .map(({ key, rows: members }) => ({
      ...key,
      ...Object.fromEntries(
        measures.map((measure) => [measure, aggregate(members, dataset.measures[measure]!)]),
      ),
    }))
    .filter((row) => (query.having ?? []).every((condition) => passes(row, condition)));
  const orderBy = query.orderBy?.length
    ? query.orderBy
    : query.by
      ? [{ field: "period", direction: "asc" as const }]
      : [];
  rows.sort((a, b) => {
    for (const order of orderBy) {
      const result = compare(a[order.field], b[order.field]);
      if (result) return order.direction === "desc" ? -result : result;
    }
    return 0;
  });
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 1000;
  const total = rows.length;
  rows = rows.slice(offset, offset + limit);
  if (dataset.maxRows !== undefined && rows.length > dataset.maxRows)
    return { ok: false, status: 422, message: "Too many rows." };
  return {
    ok: true,
    rows,
    page: { limit, offset, hasMore: offset + limit < total },
  };
}

/** A runner over an in-memory dataset that records the queries it ran. */
export function memoryRunner(dataset: MemoryDataset) {
  const queries: RuntimeQuery[] = [];
  const run: TileRunQuery = async (_name, query) => {
    queries.push(query);
    return runMemoryQuery(dataset, query);
  };
  return { run, queries };
}
