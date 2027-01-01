import type { z } from "zod";
import { budgetOf, CHART_KINDS, encodingFor } from "../../../charts/index";
import { calculationColumnNames } from "./calculations";
import { chooseChart } from "./chart-rules";
import {
  filterNamesOf,
  type AnalysisDocument,
  type AnalysisTile,
  type DashboardCompare,
  type QueryFilter,
  type sharedConditionSchema,
  type sharedFilterSchema,
  type TileFilter,
} from "./document";
import { tileCompareSpan, type CompareSpan } from "./compare-span";
import { comparisonFilter } from "./filters";
import { resolveDateRange, type DateRange } from "./date-range";
import type { DashboardDatasetFilters } from "./filter-catalog";

// The date range and the filter catalog live apart; tile-query is still where callers find them.
export * from "./date-range";
export * from "./filter-catalog";

/**
 * How a dashboard's date range and shared filters reach each tile.
 * A tile runs its own query plus a comparison for every shared filter its
 * dataset declares, and the date range as a bound on its dataset's time
 * filter. Tiles whose dataset declares neither run as saved.
 */

/** One entry of the dashboard's filters: a condition, or an "any of" group of them. */
export type SharedFilter = z.infer<typeof sharedFilterSchema>;
/** One condition on one filter: what a chip on the bar shows. */
export type SharedCondition = z.infer<typeof sharedConditionSchema>;
/** Conditions any of which holds, e.g. "plan is Pro or country is US". */
export type SharedGroup = Extract<SharedFilter, { any: unknown }>;
export type SharedFilterOperator = SharedCondition["operator"];
/** A shared filter that compares with values, rather than checking for a value at all. */
export type ValuedFilter = Extract<SharedCondition, { value: unknown }>;

export const isSharedGroup = (filter: SharedFilter): filter is SharedGroup => "any" in filter;

/** An entry's conditions: a group's, or the condition alone. */
export const conditionsOf = (filter: SharedFilter): readonly SharedCondition[] =>
  isSharedGroup(filter) ? filter.any : [filter];

/** Every filter name the entries read, groups' included, once each, in order. */
export const sharedFilterNames = (filters: readonly SharedFilter[]): string[] => [
  ...new Set(filters.flatMap((filter) => conditionsOf(filter).map((item) => item.filter))),
];

/** The separator in a group's key; filter names are identifiers, so it can't occur in one. */
const GROUP_KEY_JOIN = " or ";

/**
 * How coverage lists name an entry: a condition by its filter, a group by its
 * filters joined with " or " (`filterKeyLabel` reads either back).
 */
export const sharedFilterKey = (filter: SharedFilter) =>
  conditionsOf(filter)
    .map((item) => item.filter)
    .join(GROUP_KEY_JOIN);

/** The filter names in a coverage key: one for a condition, several for a group. */
export const filterKeyNames = (key: string) => key.split(GROUP_KEY_JOIN);

/** A coverage key in words, e.g. "Plan or Country". */
export const filterKeyLabel = (key: string, labelOf: (name: string) => string) =>
  filterKeyNames(key).map(labelOf).join(GROUP_KEY_JOIN);
/** "is not set" and "is set": they take no value. */
export const isNullCheck = (operator: SharedFilterOperator) =>
  operator === "isNull" || operator === "isNotNull";

/**
 * The condition a new chip starts at: "is", which becomes "is any of" once a
 * second value is picked, or else the first the filter declares.
 */
export function firstOperator(operators: readonly SharedFilterOperator[]): SharedFilterOperator {
  for (const operator of ["eq", "in", "neq", "notIn"] as const)
    if (operators.includes(operator)) return operator;
  return operators[0] ?? "eq";
}

/** A shared condition as the comparison a query carries. */
export function tileFilterOf(filter: SharedCondition): TileFilter {
  return "value" in filter
    ? comparisonFilter(filter.filter, filter.operator, filter.value)
    : {
        kind: "comparison",
        operator: filter.operator,
        left: { kind: "reference", name: filter.filter },
      };
}

/** A dashboard filter as a query carries it: a group is an `or` of its comparisons. */
export function queryFilterOfShared(filter: SharedFilter): QueryFilter {
  if (!isSharedGroup(filter)) return tileFilterOf(filter);
  const operands = filter.any.map(tileFilterOf);
  return operands.length === 1 ? operands[0]! : { kind: "logical", operator: "or", operands };
}

/**
 * A tile's own filter as a shared condition's shape, for the chips; null for
 * one they can't show (`like`, a relative date range, or an and/or/not group).
 * A date condition has chips of its own (`dateConditionOf`).
 */
export function sharedFilterOf(filter: QueryFilter): SharedCondition | null {
  if (filter.kind === "logical") return null;
  const name = filter.left.name;
  if (!("right" in filter)) return { filter: name, operator: filter.operator };
  if (filter.operator === "like" || filter.operator === "inDateRange") return null;
  const value = filter.right.value;
  const plain =
    value !== null && typeof value === "object" && "$hypequery" in value
      ? [...value.$hypequery.values]
      : value;
  return { filter: name, operator: filter.operator, value: plain } as SharedCondition;
}

/** What a viewer sees a dashboard through: shared filters, a date range and a comparison. */
export type DashboardFilters = {
  readonly filters: readonly SharedFilter[];
  readonly dateRange?: DateRange | null;
};

/** A view as a tile request carries it: the filters and the date range. */
export function viewBody(view: DashboardFilters) {
  return { filters: view.filters, dateRange: view.dateRange ?? null };
}

/** The calculation a tile's comparison adds when its query has none of its own. */
export const DASHBOARD_COMPARE_CALCULATION = "dashboard_compare";

/**
 * A tile's query as the dashboard compares it (AN-V2), for its measures
 * (`measures`, all by default). With the previous year, each period reads the
 * one a year earlier. With the previous period, each reads the one `back`
 * earlier, the length of the range it's drawn over (`tileCompareSpan`): the
 * range before, not just the day before. Null when the tile can't be
 * compared: not over time, no measures, row transforms, a comparison of its
 * own (kept as saved, not retargeted), or columns the compare would add
 * already in the result. The saved query is never changed; this is what one
 * view runs.
 */
export function comparedQuery(
  query: AnalysisTile["query"],
  compare: "previous-year" | CompareSpan,
  measures: readonly string[] = query.measures ?? [],
): AnalysisTile["query"] | null {
  if (!query.by || !measures.length || query.transforms?.length) return null;
  const calculations = query.calculations ?? [];
  if (calculations.some((entry) => "compare" in entry || "shift" in entry)) return null;
  const taken = new Set([
    ...(query.dimensions ?? []),
    ...(query.measures ?? []),
    ...calculations.flatMap((entry) => [entry.name, ...calculationColumnNames([entry])]),
  ]);
  const added = measures.flatMap((m) => [`${m}_previous`, `${m}_change`, `${m}_change_pct`]);
  if (
    calculations.length + measures.length > MAX_CALCULATIONS ||
    taken.has(DASHBOARD_COMPARE_CALCULATION) ||
    added.some((column) => taken.has(column))
  )
    return null;
  return {
    ...query,
    calculations: [
      ...calculations,
      ...(compare === "previous-year"
        ? [
            {
              name: DASHBOARD_COMPARE_CALCULATION,
              compare: { to: "previousYear" as const, measures: [...measures] },
            },
          ]
        : measures.map((measure) => ({
            name: `${measure}_previous`,
            shift: { measure, amount: compare.amount, unit: compare.unit },
          }))),
    ],
  };
}

/**
 * The tile's query with its comparison, over the date range that bounds it:
 * the dashboard's (`dateRange`, when it applies) or the tile's own. Null
 * without one, since Core reads earlier periods only for a bounded range.
 */
function comparedIn(
  tile: AnalysisTile,
  dateRange: DateRange | null,
  catalog: DashboardDatasetFilters | undefined,
  now: Date,
) {
  if (!tile.compare || (!dateRange && !ownsDateFilter(tile, catalog))) return null;
  const points = budgetOf(tile.chart.type).points ?? 500;
  const span = tileCompareSpan(tile, dateRange, catalog, now, points);
  // A year back needs no span: it compares even over dates that don't read as days.
  const back = tile.compare === "previous-year" ? tile.compare : span?.back;
  return back
    ? comparedQuery(
        { ...tile.query, ...(span ? { by: span.by } : {}) },
        back,
        comparedMeasures(tile),
      )
    : null;
}

/**
 * Why a tile set to compare shows nothing to compare with, in this view: no
 * date range, or one that doesn't reach it. Null when it compares, or can't at all.
 */
export function notComparedReason(
  tile: AnalysisTile,
  view: DashboardFilters,
  plan: Pick<TileFilterPlan, "compared" | "appliesDate" | "dateOverridden">,
): string | null {
  if (!tile.compare || plan.compared || !takesCompare(tile)) return null;
  if (!view.dateRange) return "set a date range to compare";
  if (plan.dateOverridden) return "this chart sets its own dates";
  return plan.appliesDate ? null : "the date range doesn't apply to this chart";
}

/** A query holds at most this many calculations (`tileQuerySchema`). */
const MAX_CALCULATIONS = 20;

/** The charts an earlier period reads beside the current one on: along time, as lines, areas or bars. */
const COMPARED_CHARTS: ReadonlySet<AnalysisTile["chart"]["type"]> = new Set([
  "line",
  "area",
  "bar",
]);

/**
 * The measures a tile's comparison adds an earlier value for on a
 * tile: those its chart draws. Empty when the comparison means nothing
 * there: a table, pie or other chart not drawn along time, or a tile that
 * ignores the date range.
 */
/** Whether the dashboard's date range leaves a tile alone: it ignores the range, or every dashboard filter. */
export const ignoresDateRange = (
  tile: Pick<AnalysisTile, "ignoreDateRange" | "ignoreDashboardFilters"> | undefined,
) => Boolean(tile?.ignoreDateRange || tile?.ignoreDashboardFilters);

type DateScope = "ignoreDateRange" | "ignoreDashboardFilters";

function comparedMeasures(tile: Pick<AnalysisTile, "query" | "chart" | DateScope>) {
  const { query, chart } = tile;
  if (ignoresDateRange(tile) || !query.by || !COMPARED_CHARTS.has(chart.type)) return [];
  if (encodingFor(chart.type, query, chart).x !== "period") return [];
  const measures = query.measures ?? [];
  if (!chart.y?.length) return measures;
  // A measure with its own filter is a column of its own, compared as any measure is.
  const filtered = (query.calculations ?? []).flatMap((entry) =>
    "filter" in entry ? [entry.name] : [],
  );
  return [...measures, ...filtered].filter((column) => chart.y!.includes(column));
}

/**
 * A number over the whole range (a KPI without `by`): compared, it runs again
 * over the range before, and shows each measure's change (`previousRange`).
 */
export function comparesTotal(tile: Pick<AnalysisTile, "query" | "chart" | DateScope>) {
  const { query } = tile;
  return (
    tile.chart.type === "kpi" &&
    !ignoresDateRange(tile) &&
    !query.by &&
    !!query.measures?.length &&
    !query.transforms?.length
  );
}

/**
 * Whether a tile can be compared with an earlier period: a chart along time
 * (`comparedMeasures`) or a number over the range (`comparesTotal`).
 */
export function takesCompare(tile: Pick<AnalysisTile, "query" | "chart" | DateScope>) {
  return (
    comparesTotal(tile) ||
    comparedQuery(tile.query, "previous-year", comparedMeasures(tile)) !== null
  );
}

/**
 * A document from before tiles compared themselves: its default comparison
 * (`document.compare`) moves onto each tile that takes it and hasn't its own.
 */
export function withTileCompares<T extends AnalysisDocument>(document: T): T {
  if (!document.compare) return document;
  const { compare, ...rest } = document;
  return {
    ...rest,
    tiles: document.tiles.map((tile) =>
      tile.compare || !takesCompare(tile) ? tile : { ...tile, compare },
    ),
  } as T;
}

/**
 * A tile's chart as the dashboard compares it: each measure it draws beside
 * its earlier value (`compare`), the values re-derived for the compared query.
 */
export function comparedChart(
  chart: AnalysisTile["chart"],
  query: AnalysisTile["query"],
  compare: DashboardCompare,
): AnalysisTile["chart"] {
  return { ...chooseChart(query, { ...chart, compare }), compare };
}

/**
 * How filters reach a chart (decision 0015 §7). Three levels, each for
 * a different reason:
 *
 * 1. The data model: how the business always counts something ("revenue
 *    excludes refunds") lives in a measure or dataset, never on a chart.
 * 2. The chart's own filters (`tile.query.filters`): part of what the chart
 *    means ("Enterprise revenue by month"). Saved, shown on the tile, not
 *    changed by viewers.
 * 3. Dashboard filters and the date range: what a viewer slices every chart
 *    by. Each applies to every tile whose dataset can take it, unless the
 *    tile opts out (`ignoreFilters`, `ignoreDateRange`).
 *
 * All that apply must hold together, with one exception: a dashboard filter
 * on a field the chart already filters is left out for that chart, since the
 * chart says what it is about (an "EMEA revenue" tile stays EMEA when the
 * dashboard picks AMER, rather than showing nothing). The date range is the
 * same: a chart with its own condition on the dashboard's date filter
 * ("always the last 90 days") keeps its own dates (`dateOverridden`).
 */
export type TileFilterPlan = {
  /** The query the tile runs: its own, with the dashboard's filters that apply. */
  readonly query: AnalysisTile["query"];
  /** The dashboard's comparison it runs with (AN-V2): null when off, or the tile can't take it. */
  readonly compared: DashboardCompare | null;
  /** The date range narrowed it. */
  readonly appliesDate: boolean;
  /** The date range was left out because the chart bounds the same date itself. */
  readonly dateOverridden: boolean;
  /**
   * Dashboard filters its dataset can't take. Each list names an entry by
   * `sharedFilterKey`: a group ("plan or country") lands in one list whole,
   * the first that one of its conditions falls in, and is applied only when
   * every one of them would be.
   */
  readonly skipped: readonly string[];
  /**
   * Dashboard filters its dataset declares, but not with the viewer's
   * operator (e.g. "is one of" where it only takes "is"): left out, with a
   * note, rather than sent for the query to fail on.
   */
  readonly refused: readonly string[];
  /** Dashboard filters left out because the chart filters the same field. */
  readonly overridden: readonly string[];
  /** Dashboard filters the tile opts out of. */
  readonly ignored: readonly string[];
  /** Dashboard filters that narrowed it (the date range is `appliesDate`). */
  readonly applied: readonly string[];
  /**
   * For each "any of" group left out, by key: the filters in it that kept it
   * out, for the tile's note ("Country doesn't apply here").
   */
  readonly blockedBy: Readonly<Record<string, readonly string[]>>;
};

/**
 * The fields a chart's own filters read: each filter's name, and the field a
 * named filter reads, through and/or/not groups too: a chart filtered to "US
 * or mobile" is about country and device, so it keeps them.
 */
function chartFilterFields(
  tile: Pick<AnalysisTile, "query"> | undefined,
  catalog: DashboardDatasetFilters | undefined,
) {
  const fields = new Set<string>();
  for (const name of filterNamesOf(tile?.query.filters)) {
    fields.add(name);
    const field = catalog?.filters.find((option) => option.name === name)?.field;
    if (field) fields.add(field);
  }
  return fields;
}

/**
 * Whether a chart's own filters read the dataset's date filter (a relative
 * range, fixed days, any condition on it), so the dashboard's date range
 * leaves it to them rather than also bounding it.
 */
export function ownsDateFilter(
  tile: Pick<AnalysisTile, "query"> | undefined,
  catalog: DashboardDatasetFilters | undefined,
): boolean {
  const dateFilter = catalog?.dateFilter;
  if (!dateFilter) return false;
  const own = chartFilterFields(tile, catalog);
  const field = catalog.filters.find((option) => option.name === dateFilter)?.field;
  return own.has(dateFilter) || Boolean(field && own.has(field));
}

/**
 * Whether dragging across a tile narrows the date range. The range bounds each
 * dataset's own time: so only a tile grouped by a time grain over a dataset it
 * can bound, and that neither ignores it nor bounds the same date itself.
 */
export const zoomsDateRange = (
  catalog: DashboardDatasetFilters | undefined,
  tile: Pick<AnalysisTile, "chart" | "query" | DateScope>,
) =>
  CHART_KINDS[tile.chart.type].zoomable &&
  Boolean(catalog?.dateFilter) &&
  tile.query.by !== undefined &&
  !ignoresDateRange(tile) &&
  !ownsDateFilter(tile, catalog);

/**
 * The comparisons a view adds to a query on one dataset (all but `except`),
 * and why the others were left out.
 */
function viewComparisons(
  view: DashboardFilters,
  catalog: DashboardDatasetFilters | undefined,
  now: Date,
  except?: string,
  tile?: Pick<AnalysisTile, "query" | "ignoreFilters" | DateScope>,
): Omit<TileFilterPlan, "query" | "compared"> & { readonly added: QueryFilter[] } {
  const options = new Map(catalog?.filters.map((filter) => [filter.name, filter]));
  const opted = new Set(tile?.ignoreFilters ?? []);
  const own = chartFilterFields(tile, catalog);
  const lists: Record<Reach, string[]> = {
    ignored: [],
    skipped: [],
    refused: [],
    overridden: [],
    applied: [],
  };
  const added: QueryFilter[] = [];
  const blockedBy: Record<string, string[]> = {};
  const reachOf = (filter: SharedCondition): Reach => {
    const option = options.get(filter.filter);
    if (tile?.ignoreDashboardFilters || opted.has(filter.filter)) return "ignored";
    if (!option) return "skipped";
    // The same name on another dataset may compare differently.
    // Null checks ("is set") apply to any declared filter, as before.
    if (
      !isNullCheck(filter.operator) &&
      option.operators.length > 0 &&
      !option.operators.includes(filter.operator)
    )
      return "refused";
    if (own.has(filter.filter) || (option.field && own.has(option.field))) return "overridden";
    return "applied";
  };
  for (const filter of view.filters) {
    const conditions = conditionsOf(filter);
    // A value list leaves out its own filter, and any group that reads it.
    if (except !== undefined && conditions.some((item) => item.filter === except)) continue;
    const reaches = conditions.map(reachOf);
    // All or nothing: one condition left out leaves the whole group out.
    const reach = REACH_ORDER.find((item) => reaches.includes(item)) ?? "applied";
    const key = sharedFilterKey(filter);
    lists[reach].push(key);
    if (reach === "applied") added.push(queryFilterOfShared(filter));
    else if (conditions.length > 1)
      blockedBy[key] = conditions
        .filter((_, index) => reaches[index] === reach)
        .map((item) => item.filter);
  }
  const dateOverridden = Boolean(
    view.dateRange && !ignoresDateRange(tile) && tile && ownsDateFilter(tile, catalog),
  );
  const dateFilter =
    view.dateRange && !ignoresDateRange(tile) && !dateOverridden ? catalog?.dateFilter : null;
  if (view.dateRange && dateFilter) {
    const { from, to } = resolveDateRange(view.dateRange, now);
    added.push(comparisonFilter(dateFilter, "gte", from), comparisonFilter(dateFilter, "lt", to));
  }
  return { added, appliesDate: Boolean(dateFilter), dateOverridden, ...lists, blockedBy };
}

/** Why a dashboard filter does or doesn't reach a tile, most telling first. */
type Reach = "ignored" | "skipped" | "refused" | "overridden" | "applied";
const REACH_ORDER = [
  "ignored",
  "skipped",
  "refused",
  "overridden",
] as const satisfies readonly Reach[];

/**
 * The query a tile runs on a dashboard, as the viewer currently filters it
 * (see `TileFilterPlan`). The dashboard's filters are appended to the tile's
 * own as further entries, never merged into them: query filters are AND-ed,
 * so a tile's and/or/not group keeps its meaning and the view narrows it.
 */
export function tileQuery(
  tile: AnalysisTile,
  view: DashboardFilters,
  catalog: DashboardDatasetFilters | undefined,
  now: Date,
): TileFilterPlan {
  const { added, ...plan } = viewComparisons(view, catalog, now, undefined, tile);
  // The tile's comparison holds with the filters: both periods are read through them.
  const compared = comparedIn(tile, plan.appliesDate ? view.dateRange! : null, catalog, now);
  const own = compared ?? tile.query;
  const comparing = { compared: compared ? tile.compare! : null };
  if (added.length === 0) return { query: own, ...plan, ...comparing };
  return {
    query: { ...own, filters: [...(own.filters ?? []), ...added] },
    ...plan,
    ...comparing,
  };
}

/** How many values the value list offers. */
export const FILTER_VALUE_LIMIT = 100;

/**
 * The query behind a filter's value list: the distinct values of its field,
 * most rows first when the dataset counts rows, narrowed by the view's other
 * filters so the counts match what the tiles show. Null when the field can't
 * be grouped.
 */
export function filterValuesQuery(
  name: string,
  view: DashboardFilters,
  catalog: DashboardDatasetFilters,
  now: Date,
  /** Text the values contain, searched on the server where the filter takes `like`. */
  search?: string,
): AnalysisTile["query"] | null {
  const option = catalog.filters.find((filter) => filter.name === name);
  const field = option?.field;
  if (!field) return null;
  const { added } = viewComparisons(view, catalog, now, name);
  const term = search?.trim();
  if (term && option.searchable)
    added.push({
      kind: "comparison",
      operator: "like",
      left: { kind: "reference", name },
      // The text as typed: its own % and _ match themselves.
      right: { kind: "literal", value: `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%` },
    });
  const count = catalog.countMeasure;
  return {
    dimensions: [field],
    ...(count ? { measures: [count] } : {}),
    ...(added.length ? { filters: added } : {}),
    orderBy: [count ? { field: count, direction: "desc" } : { field, direction: "asc" }],
    limit: FILTER_VALUE_LIMIT,
  };
}
