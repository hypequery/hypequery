import type { ValueFormat } from "../../../protocol";
import { numeric } from "../../charts/data";
import { calculationColumns, changeColumns, type QueryCalculation } from "./calculations";
import type { QueryTransform } from "./document";

/** Result values as numbers: ClickHouse quotes 64-bit integers, so `"1234"` reads as 1234. */
export { numeric };

export type TransformRow = Readonly<Record<string, unknown>>;

export type TransformQuery = {
  readonly by?: string | undefined;
  readonly dimensions?: readonly string[] | undefined;
  readonly measures?: readonly string[] | undefined;
  readonly orderBy?:
    readonly { readonly field: string; readonly direction: "asc" | "desc" }[] | undefined;
  readonly limit?: number | undefined;
  readonly calculations?: readonly QueryCalculation[] | undefined;
  readonly transforms?: readonly QueryTransform[] | undefined;
};

export const MAX_TRANSFORM_ROWS = 10_000;

/** Transforms that read across rows (a compare's periods, a topN's partitions), unlike derive. */
const ACROSS_ROWS: ReadonlySet<QueryTransform["op"]> = new Set(["compare", "topN"]);

/**
 * The rows a query's cross-row transforms (compare, topN) were computed
 * from, when that input stopped at its row cap: their figures then cover
 * only those first rows. Null when the input was whole, or when the only
 * transforms are derive, which works row by row. The cap is reached when the
 * gateway says more rows matched; without its page, when the rows fill the
 * limit (exactly `limit` rows with `hasMore: false` were all there were).
 */
export function transformedFromFirstRows(
  query: TransformQuery,
  inputRows: number,
  page?: { readonly hasMore: boolean } | undefined,
): number | null {
  if (!(query.transforms ?? []).some((transform) => ACROSS_ROWS.has(transform.op))) return null;
  const limit = transformExecutionQuery(query).limit;
  const capped = page ? page.hasMore : limit !== undefined && inputRows >= limit;
  return capped ? inputRows : null;
}

/** The sentence a card or tool result says when transforms covered only the first rows. */
export function firstRowsNote(rows: number) {
  return `Calculated from the first ${rows.toLocaleString("en")} rows only: more rows matched, so the comparisons and rankings may be incomplete.`;
}

/** The semantic data plane must never receive the app's result transforms. */
export function executionQuery<T extends { readonly transforms?: readonly QueryTransform[] }>(
  query: T,
): Omit<T, "transforms"> {
  const { transforms, ...execution } = query;
  void transforms;
  return execution;
}

/**
 * The bounded semantic query every transform surface evaluates before
 * applying transforms. Capped input must be the same rows on every run, so a
 * query without its own `orderBy` is ordered by its grouping columns,
 * ascending: `period` first when it has `by`, then its dimensions.
 */
export function transformExecutionQuery<T extends TransformQuery>(
  query: T,
): Omit<T, "transforms"> & Pick<TransformQuery, "orderBy"> {
  const execution = executionQuery(query);
  if (!query.transforms?.length) return execution;
  const grouping = [...(query.by ? ["period"] : []), ...(query.dimensions ?? [])];
  return {
    ...execution,
    ...(query.orderBy?.length || !grouping.length
      ? {}
      : { orderBy: grouping.map((field) => ({ field, direction: "asc" as const })) }),
    limit: Math.min(query.limit ?? MAX_TRANSFORM_ROWS, MAX_TRANSFORM_ROWS),
  };
}

/** Columns present after every transform, in their stable display/export order. */
export function transformResultFields(query: TransformQuery): string[] {
  let fields = [
    ...(query.by ? ["period"] : []),
    ...(query.dimensions ?? []),
    ...(query.measures ?? []),
    // Calculations' columns follow the measures, as Core returns them.
    ...calculationColumns(query.calculations).map((column) => column.name),
  ];
  for (const transform of query.transforms ?? []) {
    if (transform.op === "derive") {
      if (!fields.includes(transform.name)) fields.push(transform.name);
    } else if (transform.op === "compare") {
      fields = [
        ...transform.groupBy,
        ...transform.measures.flatMap((measure) => [
          `${measure}_current`,
          `${measure}_previous`,
          `${measure}_change`,
          `${measure}_change_percent`,
        ]),
      ];
    } else {
      const rank = transform.rankAs ?? "rank";
      if (!fields.includes(rank)) fields.push(rank);
    }
  }
  return fields;
}

/** The axes and values a chart should use for the transformed rows. */
export function transformQueryShape(query: TransformQuery): {
  readonly by?: string;
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
} {
  let by = query.by;
  let dimensions = [...(query.dimensions ?? [])];
  // A calculation's column is drawn with the measures, so a chart never hides
  // a % change, an earlier period or a share the result has (AN-V1). Two stay
  // in the table: a rank, an ordinal, and a compare's absolute change, which
  // is the gap between the measure and its dashed previous period.
  const absolute = new Set(
    (query.calculations ?? []).flatMap((entry) =>
      "compare" in entry ? (entry.compare.measures ?? []).map((m) => `${m}_change`) : [],
    ),
  );
  let measures = [
    ...(query.measures ?? []),
    ...calculationColumns(query.calculations)
      .filter((column) => column.kind !== "rank" && !absolute.has(column.name))
      .map((column) => column.name),
  ];
  let derived: string[] = [];
  for (const transform of query.transforms ?? []) {
    if (transform.op === "derive") derived.push(transform.name);
    else if (transform.op === "compare") {
      by = undefined;
      dimensions = [...transform.groupBy];
      measures = transform.measures.flatMap((measure) => [
        `${measure}_current`,
        `${measure}_previous`,
        `${measure}_change`,
        `${measure}_change_percent`,
      ]);
      derived = [];
    }
  }
  if (derived.length) measures = derived;
  return { ...(by ? { by } : {}), dimensions, measures };
}

/** A computed ratio: a fraction always, so the 0–100 guess (`percentScale`) leaves it alone. */
const COMPARE_PERCENT: ValueFormat = { kind: "percent", decimals: 1, fraction: true };
const sameFormat = (left: ValueFormat, right: ValueFormat) =>
  left.kind === right.kind &&
  left.currency === right.currency &&
  left.decimals === right.decimals &&
  left.compact === right.compact &&
  left.fraction === right.fraction;

/**
 * How the columns transforms add read, from the formats of the fields they
 * come from: a compare's current, previous and change values read as their
 * measure, its change percent as a percent; the sum or difference of two
 * fields that read alike reads the same. Other derived values have no format.
 */
export function transformFormats(
  query: TransformQuery,
  formats: Readonly<Record<string, ValueFormat>>,
): Record<string, ValueFormat> {
  const known: Record<string, ValueFormat> = { ...formats };
  const added: Record<string, ValueFormat> = {};
  const set = (field: string, format: ValueFormat | undefined) => {
    if (format) known[field] = added[field] = format;
  };
  // A ratio (a % change, a share) reads as a percent; a variant of a measure
  // (filtered, shifted, windowed, its previous value or change) as the measure.
  // A change reads with its sign ("+12.5%").
  const changes = changeColumns(query.calculations);
  const signed = (format: ValueFormat | undefined, column: string) =>
    format && changes.has(column) ? { ...format, signed: true } : format;
  for (const column of calculationColumns(query.calculations)) {
    if (column.format === "ratio") set(column.name, signed(COMPARE_PERCENT, column.name));
    else if (column.kind === "rank") set(column.name, { kind: "number", decimals: 0 });
    else if (column.measure) {
      // A change with no known format still reads with its sign.
      const format: ValueFormat | undefined =
        known[column.measure] ?? (changes.has(column.name) ? { kind: "number" } : undefined);
      set(column.name, signed(format, column.name));
    }
  }
  for (const transform of query.transforms ?? []) {
    if (transform.op === "derive") {
      const left = known[transform.left];
      const right = known[transform.right];
      const additive = transform.operator === "add" || transform.operator === "subtract";
      if (additive && left && right && sameFormat(left, right)) set(transform.name, left);
    } else if (transform.op === "compare") {
      for (const measure of transform.measures) {
        for (const suffix of ["current", "previous", "change"])
          set(`${measure}_${suffix}`, known[measure]);
        set(`${measure}_change_percent`, COMPARE_PERCENT);
      }
    }
  }
  return added;
}

function keyOf(row: TransformRow, fields: readonly string[]): string {
  return JSON.stringify(fields.map((field) => row[field]));
}

function derive(
  rows: readonly TransformRow[],
  transform: Extract<QueryTransform, { op: "derive" }>,
) {
  return rows.map((row) => {
    const left = numeric(row[transform.left]);
    const right = numeric(row[transform.right]);
    let value: number | null = null;
    if (left !== null && right !== null) {
      if (transform.operator === "add") value = left + right;
      else if (transform.operator === "subtract") value = left - right;
      else if (transform.operator === "multiply") value = left * right;
      else if (right !== 0) value = left / right;
    }
    return { ...row, [transform.name]: value };
  });
}

function compare(
  rows: readonly TransformRow[],
  transform: Extract<QueryTransform, { op: "compare" }>,
): readonly TransformRow[] {
  const groups = new Map<
    string,
    { values: Record<string, unknown>; current?: TransformRow; previous?: TransformRow }
  >();
  for (const row of rows) {
    const period = row[transform.periodField];
    if (period !== transform.current && period !== transform.previous) continue;
    const key = keyOf(row, transform.groupBy);
    let group = groups.get(key);
    if (!group) {
      group = {
        values: Object.fromEntries(transform.groupBy.map((field) => [field, row[field]])),
      };
      groups.set(key, group);
    }
    if (period === transform.current) group.current = row;
    else group.previous = row;
  }
  return [...groups.values()].map((group) => {
    const result: Record<string, unknown> = { ...group.values };
    for (const measure of transform.measures) {
      const current = numeric(group.current?.[measure]);
      const previous = numeric(group.previous?.[measure]);
      const change = current !== null && previous !== null ? current - previous : null;
      result[`${measure}_current`] = current;
      result[`${measure}_previous`] = previous;
      result[`${measure}_change`] = change;
      result[`${measure}_change_percent`] =
        change !== null && previous !== null && previous !== 0 ? change / previous : null;
    }
    return result;
  });
}

function topN(rows: readonly TransformRow[], transform: Extract<QueryTransform, { op: "topN" }>) {
  const partitions = new Map<string, TransformRow[]>();
  for (const row of rows) {
    const key = keyOf(row, transform.partitionBy);
    const partition = partitions.get(key);
    if (partition) partition.push(row);
    else partitions.set(key, [row]);
  }
  const direction = transform.direction === "asc" ? 1 : -1;
  return [...partitions.values()].flatMap((partition) =>
    partition
      .map((row, index) => ({ row, index, value: numeric(row[transform.orderBy]) }))
      .sort((left, right) => {
        if (left.value === null) return right.value === null ? left.index - right.index : 1;
        if (right.value === null) return -1;
        return (left.value - right.value) * direction || left.index - right.index;
      })
      .slice(0, transform.limit)
      .map(({ row }, index) => ({ ...row, [transform.rankAs ?? "rank"]: index + 1 })),
  );
}

/** Applies transforms in declaration order to the bounded result set. */
export function applyQueryTransforms(
  rows: readonly TransformRow[],
  transforms: readonly QueryTransform[] | undefined,
): readonly TransformRow[] {
  return (transforms ?? []).reduce<readonly TransformRow[]>((result, transform) => {
    if (transform.op === "derive") return derive(result, transform);
    if (transform.op === "compare") return compare(result, transform);
    return topN(result, transform);
  }, rows);
}
