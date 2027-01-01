import { budgetOf } from "../../../charts/index";
import { axisFields, valueColumns } from "./chart-rules";
import type { AnalysisTile, ChartSpec } from "./document";
import { transformQueryShape } from "./transforms";

type Query = AnalysisTile["query"];

/**
 * A chart whose `format` is said of the column it belongs to, the query's
 * first measure. Left on the chart it would follow whichever measure came
 * first next: orders in dollars, where revenue was.
 */
export function formatsByColumn(chart: ChartSpec, query: Query): ChartSpec {
  const first = query.measures?.[0] ?? chart.y?.[0];
  if (!chart.format || !first) return chart;
  const { format, ...rest } = chart;
  return { ...rest, formats: { [first]: format, ...chart.formats } };
}

/** The most categories a chart draws before it stops being one. */
const MAX_DRAWN_CATEGORIES = 50;

/**
 * How many categories the tile's own query asks for ("the top 20 plans", the
 * rest as Other or not), or null where a limit cuts rows rather than
 * categories: over time, or with a split.
 */
export function ownTop(query: Query, chart: ChartSpec): number | null {
  if (query.by || !chart.x || budgetOf(chart.type).categories === undefined) return null;
  const asked =
    query.other?.dimension === chart.x
      ? query.other.n
      : query.limit !== undefined && query.dimensions?.length === 1 && !query.limitBy
        ? query.limit
        : null;
  return asked && Math.min(asked, MAX_DRAWN_CATEGORIES);
}

/** The chart drawing as many categories as its query asks for, unless the tile itself draws fewer. */
export function withOwnTop(
  chart: ChartSpec,
  tile: Pick<AnalysisTile, "query" | "chart">,
): ChartSpec {
  const top = ownTop(tile.query, chart);
  if (top === null) return chart;
  const topN = Math.min(top, tile.chart.display?.topN ?? top);
  return { ...chart, display: { ...chart.display, topN } };
}

const keyed = <T>(
  entries: Readonly<Record<string, T>> | undefined,
  has: (name: string) => boolean,
) => Object.fromEntries(Object.entries(entries ?? {}).filter(([name]) => has(name)));

/** The chart with what it says of columns its new query no longer returns taken out. */
export function lookForQuery(saved: ChartSpec, before: Query, query: Query): ChartSpec {
  const chart = formatsByColumn(saved, before);
  const columns = new Set([...axisFields(transformQueryShape(query)), ...valueColumns(query)]);
  const has = (name: string) => columns.has(name);
  const next: Record<string, unknown> = { ...chart };
  const set = (key: keyof ChartSpec, value: unknown, empty: boolean) => {
    if (chart[key] === undefined) return;
    if (empty) delete next[key];
    else next[key] = value;
  };
  for (const key of ["labels", "formats"] as const) {
    const kept = keyed<unknown>(chart[key], has);
    set(key, kept, !Object.keys(kept).length);
  }
  for (const key of ["lines", "rightAxis"] as const) {
    const kept = chart[key]?.filter(has);
    set(key, kept, !kept?.length);
  }
  const lines = chart.referenceLines?.filter((line) => !("field" in line) || has(line.field));
  set("referenceLines", lines, !lines?.length);
  // Which measures may be stacked is only known of the old ones.
  if (query.measures?.some((name) => !before.measures?.includes(name))) delete next.additive;
  if (chart.table) {
    const { conditional, widths, sort, ...table } = chart.table;
    const rules = keyed(conditional, has);
    const sizes = keyed(widths, has);
    next.table = {
      ...table,
      ...(Object.keys(rules).length ? { conditional: rules } : {}),
      ...(Object.keys(sizes).length ? { widths: sizes } : {}),
      ...(sort && has(sort.field) ? { sort } : {}),
    };
  }
  return next as ChartSpec;
}
