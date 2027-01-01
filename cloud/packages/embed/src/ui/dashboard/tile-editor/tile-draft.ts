import { formatsByColumn } from "../lib/chart-look";
import { chartTypesFor, chooseChart } from "../lib/chart-rules";
import { describeFilter } from "../../describe-query";
import {
  calculationColumnNames,
  calculationLabels,
  heldCalculations,
  type QueryCalculation,
} from "../lib/calculations";
import { calculationInputs, choiceOf, withoutInputs } from "./calculation-draft";
import { drawnValues } from "./measure-options";
import {
  filterNamesOf,
  OFFERED_GRAINS,
  type AnalysisTile,
  type ChartSpec,
  type QueryFilter,
  type TileFilter,
} from "../lib/document";
import type { DashboardTileContent } from "../lib/edits";
import type { DashboardDatasetFields } from "../lib/field-catalog";
import { takesCompare } from "../lib/tile-query";

type TileQuery = AnalysisTile["query"];
export type ChartType = ChartSpec["type"];
export type TimeGrain = NonNullable<TileQuery["by"]>;
type Order = NonNullable<TileQuery["orderBy"]>[number];
export type Having = NonNullable<TileQuery["having"]>[number];
export type LimitBy = NonNullable<TileQuery["limitBy"]>;
export type OtherBucket = NonNullable<TileQuery["other"]>;

/** The grains the editor offers, as `run_query` offers them to the assistant. */
export const TIME_GRAINS: readonly TimeGrain[] = OFFERED_GRAINS;

/** The document allows this many measures, and this many dimensions, per tile. */
export const MAX_FIELDS = 10;
export const MAX_LIMIT = 10_000;

/** A chart's encoding and look, as the editor keeps it: everything but its type and measures. */
export type ChartLook = Omit<Partial<ChartSpec>, "type" | "y" | "additive">;

/**
 * A measure with its own conditions: Core's `filter` calculation,
 * one result column named `name`. With no condition yet it is the plain
 * measure, so the chart doesn't jump while the user picks one.
 */
export type FilteredMeasure = {
  readonly name: string;
  readonly measure: string;
  readonly where: readonly TileFilter[];
};

/** What the editor holds while the user builds a tile. */
export type TileDraft = {
  readonly title: string;
  readonly hideTitle: boolean;
  readonly dataset: string;
  readonly measures: readonly string[];
  /** Measures with their own filter, drawn after the plain measures. */
  readonly filtered: readonly FilteredMeasure[];
  /**
   * Core's other query calculations: trailing windows, periods to date,
   * running totals, earlier values, compares, shares, ranks and formulas, in
   * order, after the filtered measures they may read.
   */
  readonly calculations: readonly QueryCalculation[];
  readonly dimensions: readonly string[];
  readonly by: TimeGrain | null;
  readonly orderBy: readonly Order[];
  readonly limit: number | null;
  /** The tile's own filters, which hold together with the dashboard's; and/or/not groups are kept, not edited. */
  readonly filters: readonly QueryFilter[];
  /** Conditions on measures and calculation columns after grouping: "more than 100 accounts". */
  readonly having: readonly Having[];
  /** The first `n` rows of each group, in `orderBy` order: "top 3 countries per month". */
  readonly limitBy: LimitBy | null;
  /** A dimension's top `n` values by a measure, the rest as one row: "the rest as Other". */
  readonly other: OtherBucket | null;
  /** Named segments of the dataset, held together with the filters. */
  readonly segments: readonly string[];
  /** The time axis `by`, `fill` and calculations use, when not the time field. */
  readonly timeKey: string | null;
  /** Every period of a bounded range, empty ones included; null leaves it unsaid. */
  readonly fill: boolean | null;
  /** The IANA timezone buckets and time-filter bounds use; null is UTC. */
  readonly timezone: string | null;
  /** The chart type the user asked for; the chart rules have the last word. */
  readonly chartType: ChartType | null;
  /** Axis, split, stacking and how the chart looks. */
  readonly chart: ChartLook;
  /** The whole tile beside an earlier period: a number over its range, or a chart saved so. */
  readonly compare: AnalysisTile["compare"] | null;
  /** Dashboard filters the tile doesn't take, and whether the date range does. */
  readonly ignoreFilters: readonly string[];
  readonly ignoreDateRange: boolean;
  /** No dashboard filter narrows the tile, now or as they change. */
  readonly ignoreDashboardFilters: boolean;
  /** The tile's result calculations, kept as they are: the editor doesn't edit them. */
  readonly transforms?: TileQuery["transforms"];
};

const isFiltered = (
  entry: QueryCalculation,
): entry is Extract<QueryCalculation, { readonly filter: unknown }> => "filter" in entry;

/** The tile's filtered measures, as the editor edits them. */
function filteredOf(query: TileQuery): FilteredMeasure[] {
  return (query.calculations ?? []).filter(isFiltered).map((entry) => ({
    name: entry.name,
    measure: entry.filter.measure,
    where: entry.filter.where as readonly TileFilter[],
  }));
}

/** Filtered measures with a condition, as calculations; those still without one are plain measures. */
const filterCalculations = (draft: TileDraft): QueryCalculation[] =>
  draft.filtered
    .filter((entry) => entry.where.length)
    .map((entry) => ({
      name: entry.name,
      filter: { measure: entry.measure, where: [...entry.where] },
    })) as QueryCalculation[];

/** The measures a query selects: the plain ones, and filtered ones still without a condition. */
export const plainMeasures = (draft: TileDraft) => [
  ...new Set([
    ...draft.measures,
    ...draft.filtered.filter((entry) => !entry.where.length).map((entry) => entry.measure),
  ]),
];

/**
 * Measures a ratio reads that aren't picked: "Ratio of two measures"
 * may divide any two of the dataset's measures, so the query selects them to
 * feed it, but they aren't chips or drawn of their own.
 */
export function ratioOnlyMeasures(draft: TileDraft): string[] {
  const picked = new Set(plainMeasures(draft));
  const columns = new Set([
    ...calculationColumnNames(draft.calculations),
    ...draft.filtered.map((entry) => entry.name),
  ]);
  return [
    ...new Set(
      draft.calculations.flatMap((entry) =>
        choiceOf(entry) === "ratio" && "formula" in entry
          ? (entry.formula.args as readonly string[]).filter(
              (name) => !picked.has(name) && !columns.has(name),
            )
          : [],
      ),
    ),
  ];
}

/**
 * Measures selected only to feed filtered ones: with nothing else picked, a
 * query selecting no measure is refused without a group, and with one Core
 * reads it as every measure. They aren't chips or drawn of their own.
 */
export function filterFeedMeasures(draft: TileDraft): string[] {
  if (plainMeasures(draft).length || ratioOnlyMeasures(draft).length) return [];
  return [
    ...new Set(draft.filtered.filter((entry) => entry.where.length).map((entry) => entry.measure)),
  ];
}

/** A filtered measure as text, e.g. "Active accounts (Plan is “pro”)". */
export function filteredLabel(entry: FilteredMeasure, label: (name: string) => string): string {
  const conditions = entry.where.map((where) => describeFilter(where, label)).join(", ");
  return conditions ? `${label(entry.measure)} (${conditions})` : label(entry.measure);
}

/** The measures a calculation may read: the plain ones, then the filtered ones' columns. */
export const pickedMeasures = (draft: TileDraft): string[] => [
  ...plainMeasures(draft),
  ...calculationColumnNames(filterCalculations(draft)),
];

/** The value columns the query fills, in the order the chart draws them: measures, then calculations'. */
export const measureColumns = (draft: TileDraft): string[] => [
  ...plainMeasures(draft),
  ...calculationColumnNames(draftQuery(draft).calculations),
];

/**
 * A fresh column name for a filtered measure, e.g. `active_accounts_where_1`:
 * a valid identifier that no field or other column of the tile has.
 */
export function filteredName(measure: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = `${measure.replace(/[^A-Za-z0-9_]/g, "_")}_where`.slice(0, 120);
  for (let n = 1; ; n++) if (!used.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** The look without the table's own sort, which the query's replaces. */
export function withoutTableSort(look: ChartLook): ChartLook {
  if (!look.table?.sort) return look;
  const { sort: _sort, ...table } = look.table;
  void _sort;
  return { ...look, table };
}

const lookOf = (tile: AnalysisTile): ChartLook => {
  const look: Partial<ChartSpec> = { ...formatsByColumn(tile.chart, tile.query) };
  delete look.type;
  delete look.y;
  delete look.additive;
  return look;
};

/** A draft from an existing tile, or an empty one on the first dataset. */
/**
 * The measures a saved tile picked: not those only a ratio reads, which its
 * chart, drawn from the editor, leaves out of its values.
 */
function pickedOf(tile: AnalysisTile): readonly string[] {
  const measures = tile.query.measures ?? [];
  const drawn = tile.chart.y;
  if (!drawn) return measures;
  const calculations = tile.query.calculations ?? [];
  const readByRatio = new Set(
    calculations.flatMap((entry) =>
      choiceOf(entry) === "ratio" && "formula" in entry
        ? (entry.formula.args as readonly string[])
        : [],
    ),
  );
  const readOtherwise = new Set(
    calculations.flatMap((entry) => (choiceOf(entry) === "ratio" ? [] : calculationInputs(entry))),
  );
  const picked = measures.filter(
    (name) => !readByRatio.has(name) || drawn.includes(name) || readOtherwise.has(name),
  );
  // Measures that only fed filtered ones (`filterFeedMeasures`): none drawn, each filtered.
  const filtering = new Set(calculations.filter(isFiltered).map((entry) => entry.filter.measure));
  return picked.length && picked.every((name) => !drawn.includes(name) && filtering.has(name))
    ? []
    : picked;
}

export function draftOf(tile: AnalysisTile | undefined, dataset: string): TileDraft {
  if (!tile)
    return {
      title: "",
      hideTitle: false,
      dataset,
      measures: [],
      filtered: [],
      calculations: [],
      dimensions: [],
      by: null,
      orderBy: [],
      limit: null,
      filters: [],
      having: [],
      limitBy: null,
      other: null,
      segments: [],
      timeKey: null,
      fill: null,
      timezone: null,
      chartType: null,
      chart: {},
      compare: null,
      ignoreFilters: [],
      ignoreDateRange: false,
      ignoreDashboardFilters: false,
    };
  return {
    title: tile.title,
    hideTitle: tile.hideTitle ?? false,
    dataset: tile.dataset,
    measures: pickedOf(tile),
    filtered: filteredOf(tile.query),
    calculations: (tile.query.calculations ?? []).filter((entry) => !isFiltered(entry)),
    dimensions: tile.query.dimensions ?? [],
    by: tile.query.by ?? null,
    orderBy: tile.query.orderBy ?? [],
    limit: tile.query.limit ?? null,
    filters: tile.query.filters ?? [],
    having: tile.query.having ?? [],
    limitBy: tile.query.limitBy ?? null,
    other: tile.query.other ?? null,
    segments: tile.query.segments ?? [],
    timeKey: tile.query.timeKey ?? null,
    fill: tile.query.fill ?? null,
    timezone: tile.query.timezone ?? null,
    chartType: tile.chart.type,
    chart: lookOf(tile),
    compare: tile.compare ?? null,
    ignoreFilters: tile.ignoreFilters ?? [],
    ignoreDateRange: tile.ignoreDateRange ?? false,
    ignoreDashboardFilters: tile.ignoreDashboardFilters ?? false,
    ...(tile.query.transforms?.length ? { transforms: tile.query.transforms } : {}),
  };
}

/** The draft as a tile query: only what is set, in the request shape. */
export function draftQuery(draft: TileDraft): TileQuery {
  // Calculations hold only for what is still picked: one reading a measure
  // taken away, or needing a grain cleared, would have the save refused; the
  // draft keeps them, so they come back with the measure or grain.
  // Filtered measures come first: the other calculations may read them. One
  // still without a condition is its plain measure, with no column to read.
  const filtered = filterCalculations(draft);
  // With any a ratio reads but nobody picked, which only formulas may read.
  const formulaOnly = ratioOnlyMeasures(draft);
  const fed = filterFeedMeasures(draft);
  const measures = [...plainMeasures(draft), ...formulaOnly, ...fed];
  const calculations = [
    ...filtered,
    ...heldCalculations(
      withoutInputs(
        draft.calculations,
        draft.filtered.filter((entry) => !entry.where.length).map((entry) => entry.name),
      ),
      {
        ...draft,
        measures: [...measures, ...calculationColumnNames(filtered)],
        formulaOnly: [...formulaOnly, ...fed],
      },
    ),
  ];
  // A sort on a field no longer picked would be refused; `period` stays with a grain,
  // and a calculation's columns with the calculation.
  const calculated = calculationColumnNames(calculations);
  const picked = new Set([
    ...draft.dimensions,
    ...measures,
    ...calculated,
    ...(draft.by ? ["period"] : []),
  ]);
  // A filtered measure still without a condition sorts, and is limited, as its plain measure.
  const unfiltered = new Map(
    draft.filtered.filter((entry) => !entry.where.length).map((item) => [item.name, item.measure]),
  );
  const columnOf = (name: string) => unfiltered.get(name) ?? name;
  const orderBy = draft.orderBy
    .map((order) => ({ ...order, field: columnOf(order.field) }))
    .filter(
      (order, index, all) =>
        picked.has(order.field) && all.findIndex((item) => item.field === order.field) === index,
    );
  // A condition on a measure no longer picked would be refused: having needs it selected.
  const having = draft.having
    .map((condition) => ({ ...condition, measure: columnOf(condition.measure) }))
    .filter(
      (condition) => measures.includes(condition.measure) || calculated.includes(condition.measure),
    );
  // Top N per group partitions by picked dimensions (and `period` with a grain)
  // and needs a sort; "Other" regroups a picked dimension. The draft keeps
  // both, so they come back with the group or the sort.
  const limitBy = heldLimitBy(draft, orderBy);
  const other = heldOther(draft);
  return {
    ...(draft.dimensions.length ? { dimensions: [...draft.dimensions] } : {}),
    ...(measures.length ? { measures } : {}),
    ...(draft.filters.length ? { filters: [...draft.filters] } : {}),
    ...(draft.segments.length ? { segments: [...draft.segments] } : {}),
    ...(having.length ? { having } : {}),
    ...(orderBy.length ? { orderBy } : {}),
    ...(draft.by ? { by: draft.by } : {}),
    ...(draft.timeKey !== null ? { timeKey: draft.timeKey } : {}),
    // Periods to fill exist only under a grain: Core refuses `fill` without one.
    ...(draft.fill !== null && draft.by ? { fill: draft.fill } : {}),
    ...(draft.timezone !== null ? { timezone: draft.timezone } : {}),
    ...(draft.limit !== null ? { limit: draft.limit } : {}),
    ...(limitBy ? { limitBy } : {}),
    ...(other ? { other } : {}),
    ...(calculations.length ? { calculations } : {}),
    ...(draft.transforms?.length ? { transforms: [...draft.transforms] } : {}),
  };
}

/** The groups Top N per group may partition by: the picked dimensions, and `period` with a grain. */
export const limitGroups = (draft: Pick<TileDraft, "dimensions" | "by">): string[] => [
  ...draft.dimensions,
  ...(draft.by ? ["period"] : []),
];

/** Top N per group as the query holds it: on groups still picked, and only with a sort. */
function heldLimitBy(draft: TileDraft, orderBy: readonly Order[]): LimitBy | null {
  if (!draft.limitBy) return null;
  const groups = new Set(limitGroups(draft));
  const by = draft.limitBy.by.filter((field) => groups.has(field));
  if (!by.length || !orderBy.length) return null;
  return by.length === draft.limitBy.by.length ? draft.limitBy : { ...draft.limitBy, by };
}

/** "Other" as the query holds it: only while its dimension is picked. */
const heldOther = (draft: TileDraft): OtherBucket | null =>
  draft.other && draft.dimensions.includes(draft.other.dimension) ? draft.other : null;

export const isEmptyQuery = (query: TileQuery) =>
  (query.dimensions?.length ?? 0) +
    (query.measures?.length ?? 0) +
    (query.calculations?.length ?? 0) ===
  0;

/**
 * What the draft uses that the dataset's catalog doesn't have, as the
 * dashboard names a broken tile's fields: a field Published removed, or one a
 * member can't reach. Empty when the dataset itself is unavailable.
 */
export function missingFields(draft: TileDraft, fields: DashboardDatasetFields | undefined) {
  if (!fields) return [];
  const measures = new Set(fields.measures.map((measure) => measure.name));
  const dimensions = new Set(fields.dimensions.map((dimension) => dimension.name));
  const filters = new Set(fields.filters);
  const missing = new Set<string>();
  for (const name of draft.measures) if (!measures.has(name)) missing.add(name);
  for (const entry of draft.filtered) {
    if (!measures.has(entry.measure)) missing.add(entry.measure);
    for (const name of filterNamesOf(entry.where))
      if (!(name.includes(".") ? dimensions : filters).has(name)) missing.add(name);
  }
  // A calculation reads a measure, a filtered measure or an earlier calculation's column.
  const made = new Set([
    ...draft.filtered.map((entry) => entry.name),
    ...calculationColumnNames(draft.calculations),
  ]);
  for (const entry of draft.calculations) {
    for (const name of calculationInputs(entry))
      if (!measures.has(name) && !made.has(name)) missing.add(name);
  }
  for (const name of draft.dimensions) if (!dimensions.has(name)) missing.add(name);
  for (const name of filterNamesOf(draft.filters)) {
    if (!(name.includes(".") ? dimensions : filters).has(name)) missing.add(name);
  }
  if (draft.by && !fields.timeField) missing.add("period");
  // "Other" may rank by a measure the tile doesn't show.
  if (draft.other && !measures.has(draft.other.measure)) missing.add(draft.other.measure);
  // A segment the dataset no longer declares, and a time axis it no longer has.
  const segments = new Set((fields.segments ?? []).map((segment) => segment.name));
  for (const name of draft.segments) if (!segments.has(name)) missing.add(name);
  if (
    draft.timeKey !== null &&
    fields.timeKeys &&
    !fields.timeKeys.some((key) => key.name === draft.timeKey)
  )
    missing.add(draft.timeKey);
  return [...missing].sort();
}

/** The chart types this query can be drawn as. */
export function chartChoices(query: TileQuery): ChartType[] {
  if (isEmptyQuery(query)) return [];
  return chartTypesFor(query);
}

/** The draft's chart: its type and look, settled by the chart rules for its query. */
export function draftChart(
  draft: TileDraft,
  label: (name: string) => string = (name) => name,
): ChartSpec {
  const made = madeLabels(draft, label);
  const labels = { ...made, ...draft.chart.labels };
  return chooseChart(draftQuery(draft), {
    ...draft.chart,
    ...(Object.keys(labels).length ? { labels } : {}),
    ...(draft.chartType ? { type: draft.chartType } : {}),
    // Each measure as its options show it: a running total in its place, not beside it.
    // A measure only feeding filtered ones isn't drawn either.
    ...(draft.calculations.length || filterFeedMeasures(draft).length
      ? { y: drawnValues(pickedMeasures(draft), draft.calculations) }
      : {}),
  });
}

/** A field's name as the data model labels it: a measure, a dimension, else a filter. */
export const labeller =
  (fields: DashboardDatasetFields | undefined, filterLabel?: (name: string) => string) =>
  (name: string) =>
    fields?.measures.find((measure) => measure.name === name)?.label ??
    fields?.dimensions.find((dimension) => dimension.name === name)?.label ??
    filterLabel?.(name) ??
    name;

/** Each filtered measure's label, made from its measure and conditions. */
function filteredLabels(draft: TileDraft, label: (name: string) => string) {
  return Object.fromEntries(
    draft.filtered
      .filter((entry) => entry.where.length)
      .map((entry) => [entry.name, filteredLabel(entry, label)]),
  );
}

/**
 * How the draft's calculation columns read, from their measures' labels:
 * "Revenue (7-day trailing)", "Revenue / Orders". A calculation on a
 * filtered measure reads with its condition.
 */
export function calculationColumnLabels(
  draft: TileDraft,
  label: (name: string) => string,
  calculations: readonly QueryCalculation[] = draft.calculations,
): Record<string, string> {
  const filtered = filteredLabels(draft, label);
  return calculationLabels(
    {
      ...(draft.by ? { by: draft.by } : {}),
      calculations: calculations.filter((entry) => !isFiltered(entry)),
    },
    (name) => filtered[name] ?? label(name),
  );
}

/** The labels the editor makes for the columns the query has: its filtered measures' and calculations'. */
const madeLabels = (draft: TileDraft, label: (name: string) => string) => ({
  ...calculationColumnLabels(draft, label, draftQuery(draft).calculations ?? []),
  ...filteredLabels(draft, label),
});

/**
 * The draft with the labels the editor made for its filtered measures and
 * calculations taken out (and those chat saved as the bare field names), so
 * changing a condition or a calculation relabels it; a label the user typed stays.
 */
export function withoutMadeLabels(draft: TileDraft, label: (name: string) => string): TileDraft {
  const made = madeLabels(draft, label);
  const plain = calculationLabels(draftQuery(draft), {});
  const labels = draft.chart.labels;
  if (!labels) return draft;
  const kept = Object.fromEntries(
    Object.entries(labels).filter(([name, text]) => made[name] !== text && plain[name] !== text),
  );
  const chart: ChartLook = { ...draft.chart };
  if (Object.keys(kept).length) chart.labels = kept;
  else delete (chart as { labels?: unknown }).labels;
  return { ...draft, chart };
}

const ADVERB: Record<TimeGrain, string> = {
  minute: "by minute",
  hour: "hourly",
  day: "daily",
  week: "weekly",
  month: "monthly",
  quarter: "quarterly",
  year: "yearly",
};

/** A tile whose picks suggest no title, e.g. a new one. */
export const UNTITLED_TILE = "Untitled tile";

/** A title from the fields, e.g. "Revenue by Region, monthly", for a tile left untitled. */
export function suggestedTitle(
  draft: TileDraft,
  fields: DashboardDatasetFields | undefined,
  filterLabel?: (name: string) => string,
) {
  const label = labeller(fields, filterLabel);
  const measures = [
    ...draft.measures.map(label),
    ...draft.filtered.map((entry) => filteredLabel(entry, label)),
  ].join(", ");
  const dimensions = draft.dimensions.map(label).join(", ");
  const base =
    measures && dimensions ? `${measures} by ${dimensions}` : measures || dimensions || "";
  const title = base && draft.by ? `${base}, ${ADVERB[draft.by]}` : base;
  return title.slice(0, 120);
}

/**
 * The tile as the dashboard stores it: the same document chat builds for the
 * same query, title and chart type (`tileFrom` / `update_tile` in
 * `lib/analyses/operations.ts`), so a tile reads the same whichever built it.
 */
export function buildTile(
  draft: TileDraft,
  fields: DashboardDatasetFields | undefined,
  filterLabel?: (name: string) => string,
): DashboardTileContent {
  const tile = {
    title: draft.title.trim() || suggestedTitle(draft, fields, filterLabel) || UNTITLED_TILE,
    ...(draft.hideTitle ? { hideTitle: true } : {}),
    dataset: draft.dataset,
    query: draftQuery(draft),
    chart: draftChart(draft, labeller(fields, filterLabel)),
    ...(draft.ignoreFilters.length ? { ignoreFilters: [...draft.ignoreFilters] } : {}),
    ...(draft.ignoreDateRange ? { ignoreDateRange: true } : {}),
    ...(draft.ignoreDashboardFilters ? { ignoreDashboardFilters: true } : {}),
  };
  // Only where the tile can show it; the draft keeps it, so it comes back with the grain or chart.
  return draft.compare && takesCompare(tile) ? { ...tile, compare: draft.compare } : tile;
}
