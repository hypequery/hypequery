import { budgetOf, defaultPageSize } from "@hypequery/embed/internal/charts";
import type { ChartSpec } from "@/lib/analyses/document";
import { numeric } from "@hypequery/embed/internal/dashboard-lib/transforms";
import type { Row, TilePlan, TileResult } from "./tile-runner";

/** A pivot worked out in memory over rows already fetched, and the value ordering it shares. */

/** The deepest page a table serves, and the most rows on one. */
export const MAX_PAGE = 100;

export const additiveOf = (chart: ChartSpec, measures: readonly string[]) =>
  measures.filter((measure) => chart.additive?.includes(measure));

/** No value: sorts last either way, as ClickHouse puts NULLs last. */
export const absent = (value: unknown) => value === null || value === undefined || value === "";

/** Two values in ascending order; ClickHouse quotes 64-bit integers, so "10" and "9" compare as numbers. */
export function compareValues(left: unknown, right: unknown) {
  const a = numeric(left);
  const b = numeric(right);
  return a !== null && b !== null ? a - b : String(left).localeCompare(String(right));
}

/** A field's distinct values in the rows, in ascending order with no value last. */
function distinctValues(rows: readonly Row[], field: string) {
  const seen = new Map<string, unknown>();
  for (const row of rows)
    if (!seen.has(String(row[field]))) seen.set(String(row[field]), row[field]);
  return [...seen.values()].sort((left, right) =>
    absent(left) || absent(right)
      ? Number(absent(left)) - Number(absent(right))
      : compareValues(left, right),
  );
}

/** Sums of the measures over the rows, keyed by `field` (or one sum with none). */
function sumsBy(rows: readonly Row[], field: string | null, measures: readonly string[]) {
  const sums = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const key = field === null ? "" : String(row[field]);
    let sum = sums.get(key);
    if (!sum) sums.set(key, (sum = field === null ? {} : { [field]: row[field] }));
    for (const measure of measures) {
      const value = numeric(row[measure]);
      if (value !== null) sum[measure] = Number(sum[measure] ?? 0) + value;
    }
  }
  return sums;
}

/**
 * A pivot over transformed rows (calculated in memory, so not re-queryable):
 * pages the distinct values of its rows field as the pivot runner does,
 * keeps its columns within the pivot's budget, and totals over every
 * transformed row the measures that add up. A calculated column (a ratio, a
 * change) never adds up, so it has no total and no "Other" column.
 */
export function transformedPivot(
  plan: TilePlan,
  rows: readonly Row[],
  notes: string[],
): TileResult {
  const { chart, request } = plan;
  const x = chart.x!;
  const series = chart.series && chart.series !== x ? chart.series : undefined;
  const budget = budgetOf("pivot", chart.display?.topN);
  const size = Math.min(
    MAX_PAGE,
    Math.max(
      1,
      request.page?.limit ?? chart.table?.pageSize ?? budget.pageSize ?? defaultPageSize("pivot"),
    ),
  );
  const down = distinctValues(rows, x);
  const offset = Math.min(Math.max(0, request.page?.offset ?? 0), Math.max(0, down.length - 1));
  const onPage = new Set(down.slice(offset, offset + size).map(String));
  const measures = chart.y ?? [];
  let shown: ReadonlySet<string> | null = null;
  if (series) {
    const across = distinctValues(rows, series);
    const most = budget.columns ?? 40;
    if (across.length > most) {
      const first = measures[0];
      // Periods keep the latest; other columns the largest by the first measure, as ranked by query.
      const time = series === "period" || plan.timeFields.has(series);
      const scores = first ? sumsBy(rows, series, [first]) : new Map();
      const kept = time
        ? across.slice(-most)
        : first
          ? [...across]
              .sort(
                (left, right) =>
                  Number(scores.get(String(right))?.[first] ?? -Infinity) -
                  Number(scores.get(String(left))?.[first] ?? -Infinity),
              )
              .slice(0, most)
          : across.slice(0, most);
      shown = new Set(kept.map(String));
      notes.push(
        time
          ? `The last ${most} of ${across.length} columns.`
          : `The top ${most} of ${across.length} columns${first ? ` by ${first}` : ""}.`,
      );
    }
  }
  const visible = (row: Row) => !series || !shown || shown.has(String(row[series]));
  const wantsTotals = Boolean(chart.table?.totals && chart.table.totals !== "none");
  const additive = additiveOf(chart, measures);
  const totals = (field: string | null, only?: ReadonlySet<string>) =>
    [...sumsBy(rows, field, additive).entries()]
      .filter(([key]) => !only || only.has(key))
      .map(([, sum]) => sum);
  return {
    rows: rows.filter((row) => onPage.has(String(row[x])) && visible(row)),
    page: { offset, limit: size, hasMore: offset + size < down.length },
    ...(wantsTotals
      ? {
          pivotTotals: {
            rows: totals(x, onPage),
            columns: series ? totals(series, shown ?? undefined) : [],
            grand: totals(null)[0] ?? null,
          },
        }
      : {}),
    notes,
  };
}
