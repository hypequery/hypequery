import type {
  CatalogDataset,
  CatalogFilter,
  ChartSpec,
  DatasetQuery,
  DateRange,
  DateRangePreset,
  FilterOperator,
  QueryFilter,
  QueryLiteral,
  Scalar,
} from "../protocol";
import { chooseChart, type DatasetShape } from "./chart-rules";
import { dateRangeDays } from "./dashboard/lib/date-range";

/**
 * Pure helpers for editing a dataset query without the model. Every
 * edit stays inside the catalog it is given, and the server checks again.
 */

const LIST_OPERATORS: ReadonlySet<FilterOperator> = new Set(["in", "notIn", "between"]);

/** A comparison of a declared filter with a value; lists are tagged as the protocol wants. */
export function comparison(
  name: string,
  operator: FilterOperator,
  value: Scalar | readonly Scalar[],
): QueryFilter {
  const literal: QueryLiteral = Array.isArray(value)
    ? { $hypequery: { type: "array", version: 1, values: value } }
    : LIST_OPERATORS.has(operator)
      ? { $hypequery: { type: "array", version: 1, values: [value as Scalar] } }
      : (value as Scalar);
  return {
    kind: "comparison",
    operator,
    left: { kind: "reference", name },
    right: { kind: "literal", value: literal },
  };
}

/** A filter's values, whether one scalar or a tagged list. */
export function filterValues(filter: QueryFilter): readonly Scalar[] {
  const value = filter.right.value;
  return value !== null && typeof value === "object" ? value.$hypequery.values : [value];
}

/** Whether a query filter is a comparison the chips can show (not a group or a relative range). */
const isChipComparison = (filter: unknown): filter is QueryFilter => {
  const candidate = filter as Partial<QueryFilter> | null;
  return (
    candidate?.kind === "comparison" &&
    candidate.left?.kind === "reference" &&
    (candidate.operator as string) !== "inDateRange"
  );
};

/** The query's filters, read as comparisons (anything else is left untouched by edits). */
export function filtersOf(query: DatasetQuery): readonly QueryFilter[] {
  return ((query.filters ?? []) as unknown[]).filter(isChipComparison);
}

/** The filters edits leave as they are: and/or/not groups and relative date ranges. */
export function keptFiltersOf(query: DatasetQuery): readonly unknown[] {
  return (query.filters ?? []).filter((filter) => !isChipComparison(filter));
}

/** The query with these comparisons, keeping the filters edits don't touch. */
export function withComparisons(
  query: DatasetQuery,
  comparisons: readonly QueryFilter[],
): DatasetQuery {
  const filters = [...keptFiltersOf(query), ...comparisons];
  const rest: DatasetQuery = { ...query };
  delete (rest as { filters?: unknown }).filters;
  return filters.length ? { ...rest, filters } : rest;
}

const day = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (iso: string, days: number) =>
  day(new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000));

export const DATE_PRESETS: readonly { readonly preset: DateRangePreset; readonly label: string }[] =
  [
    { preset: "today", label: "Today" },
    { preset: "last-7-days", label: "Last 7 days" },
    { preset: "last-30-days", label: "Last 30 days" },
    { preset: "last-90-days", label: "Last 90 days" },
    { preset: "month-to-date", label: "Month to date" },
    { preset: "quarter-to-date", label: "Quarter to date" },
    { preset: "year-to-date", label: "Year to date" },
    { preset: "last-12-months", label: "Last 12 months" },
  ];

/** A range as inclusive UTC dates, presets counted back from `now` (as analyses count them). */
export function resolveDateRange(
  range: DateRange,
  now = new Date(),
): { readonly from: string; readonly to: string } {
  return dateRangeDays(range, now);
}

export function describeDateRange(range: DateRange): string {
  if ("preset" in range)
    return DATE_PRESETS.find((option) => option.preset === range.preset)?.label ?? range.preset;
  return `${range.from} – ${range.to}`;
}

/**
 * The declared filter a date range applies through: one over a date or
 * timestamp that can bound both ends. Without one, a range can't apply to
 * the dataset and the controls don't offer it.
 */
export function timeFilterOf(dataset: CatalogDataset | undefined): CatalogFilter | undefined {
  return dataset?.filters.find(
    (filter) =>
      /date|time/i.test(filter.type) &&
      (filter.operators.includes("between") ||
        (filter.operators.includes("gte") && filter.operators.includes("lt"))),
  );
}

/** The comparisons that keep rows within a range, through `filter`. */
export function rangeFilters(
  filter: CatalogFilter,
  range: DateRange,
  now?: Date,
): readonly QueryFilter[] {
  const { from, to } = resolveDateRange(range, now);
  // Half-open on the day after `to`, so the last day counts whole for timestamps.
  return filter.operators.includes("gte") && filter.operators.includes("lt")
    ? [comparison(filter.name, "gte", from), comparison(filter.name, "lt", addDays(to, 1))]
    : [comparison(filter.name, "between", [from, to])];
}

/** Whether a filter on the query is the range through the time filter. */
const isRange = (filter: QueryFilter, timeFilter: CatalogFilter | undefined) =>
  timeFilter !== undefined &&
  isChipComparison(filter) &&
  filter.left.name === timeFilter.name &&
  (filter.operator === "between" || filter.operator === "gte" || filter.operator === "lt");

/** The range a query is limited to, if it was set through the time filter. */
export function rangeOf(
  query: DatasetQuery,
  timeFilter: CatalogFilter | undefined,
): { readonly from: string; readonly to: string } | null {
  const range = filtersOf(query).filter((filter) => isRange(filter, timeFilter));
  if (!range.length) return null;
  const between = range.find((filter) => filter.operator === "between");
  if (between) {
    const [from, to] = filterValues(between);
    return { from: String(from), to: String(to) };
  }
  const from = range.find((filter) => filter.operator === "gte");
  const to = range.find((filter) => filter.operator === "lt");
  if (!from || !to) return null;
  return { from: String(filterValues(from)[0]), to: addDays(String(filterValues(to)[0]), -1) };
}

/** The filters that aren't the range: the chips a card shows. */
export function chipFilters(
  query: DatasetQuery,
  timeFilter: CatalogFilter | undefined,
): readonly QueryFilter[] {
  return filtersOf(query).filter((filter) => !isRange(filter, timeFilter));
}

/** Replaces (or, with null, removes) the query's range. */
export function withRange(
  query: DatasetQuery,
  timeFilter: CatalogFilter,
  range: DateRange | null,
  now?: Date,
): DatasetQuery {
  const kept = ((query.filters ?? []) as QueryFilter[]).filter(
    (filter) => !isRange(filter, timeFilter),
  );
  const filters = range ? [...kept, ...rangeFilters(timeFilter, range, now)] : kept;
  const rest: DatasetQuery = { ...query };
  delete (rest as { filters?: unknown }).filters;
  return filters.length ? { ...rest, filters } : rest;
}

/** The page filters a dataset declares (with that operator); the rest don't apply to it. */
export function pageFiltersFor(
  dataset: CatalogDataset | undefined,
  filters: readonly QueryFilter[],
): readonly QueryFilter[] {
  return filters.filter((filter) =>
    dataset?.filters.some(
      (declared) =>
        declared.name === filter.left.name && declared.operators.includes(filter.operator),
    ),
  );
}

const same = (a: QueryFilter, b: QueryFilter) => JSON.stringify(a) === JSON.stringify(b);

/** The query narrowed to `filters`, each added once. */
export function withFilters(query: DatasetQuery, filters: readonly QueryFilter[]): DatasetQuery {
  const own = filtersOf(query);
  const added = filters.filter((filter) => !own.some((existing) => same(existing, filter)));
  return added.length
    ? { ...query, filters: [...((query.filters ?? []) as QueryFilter[]), ...added] }
    : query;
}

/** The query without `filters`, e.g. before keeping an edit the page filters were added to. */
export function withoutFilters(query: DatasetQuery, filters: readonly QueryFilter[]): DatasetQuery {
  if (!filters.length || !query.filters) return query;
  const kept = filtersOf(query).filter((filter) => !filters.some((page) => same(page, filter)));
  return withComparisons(query, kept);
}

/**
 * The query with `measure` added or removed, or null when that would leave it
 * measuring nothing. A removed measure takes its having conditions with it:
 * a condition on a measure no longer selected would be refused.
 */
export function withMeasureToggled(query: DatasetQuery, measure: string): DatasetQuery | null {
  const measures = query.measures ?? [];
  if (!measures.includes(measure)) return { ...query, measures: [...measures, measure] };
  const kept = measures.filter((name) => name !== measure);
  if (!kept.length) return null;
  const next: DatasetQuery = { ...query, measures: kept };
  const having = query.having?.filter((condition) => condition.measure !== measure);
  if (having?.length) return { ...next, having };
  delete (next as { having?: unknown }).having;
  return next;
}

/** What the chart rules need from the catalog: time fields, formats, labels, sums. */
export function datasetShapeOf(dataset: CatalogDataset): DatasetShape {
  const labels: Record<string, string> = {};
  for (const field of [...dataset.dimensions, ...dataset.measures])
    if (field.label) labels[field.name] = field.label;
  return {
    timeDimensions: new Set(dataset.dimensions.filter((field) => field.time).map((f) => f.name)),
    formats: Object.fromEntries(
      dataset.measures.flatMap((measure) =>
        measure.format ? [[measure.name, measure.format]] : [],
      ),
    ),
    labels,
    additive: new Set(dataset.measures.filter((measure) => measure.additive).map((m) => m.name)),
  };
}

/**
 * The chart for an edited query: the shape rules choose, keeping the view
 * the person picked when it still fits.
 */
export function chartFor(
  query: DatasetQuery,
  dataset: CatalogDataset,
  hint?: ChartSpec["type"],
): ChartSpec {
  const spec = chooseChart(query, hint ? { type: hint } : undefined, datasetShapeOf(dataset));
  if (!hint || spec.type === hint || hint === "table") return spec;
  // A stacked bar wants the same shape as a split bar; offer it when the rules allow bars.
  if (hint === "stacked-bar" && spec.type === "bar" && spec.series) return { ...spec, type: hint };
  return spec;
}

/** How a field reads in the controls: its label, or its name. */
export function fieldLabel(dataset: CatalogDataset | undefined, name: string): string {
  return (
    dataset?.dimensions.find((field) => field.name === name)?.label ??
    dataset?.measures.find((field) => field.name === name)?.label ??
    dataset?.filters.find((field) => field.name === name)?.label ??
    name
  );
}
