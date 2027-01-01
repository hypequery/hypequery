import type { AnalysisTile } from "./document";
import { resolveDateRange, type DateRange } from "./date-range";
import type { DashboardDatasetFilters } from "./filter-catalog";
import { dateConditionOf, pairDayBounds, relativeRangeDays, unitStart } from "./tile-dates";

/*
 * How far back a chart along time reads for its "previous period": as many of
 * its own periods as its date range touches, so 1-31 August by day is drawn
 * beside July, and January to March by month beside October to December.
 */

type Grain = NonNullable<AnalysisTile["query"]["by"]>;
export type CompareSpan = { readonly amount: number; readonly unit: Grain };

/** The most periods Core shifts by. */
const MAX_SHIFT = 1000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** How many periods of `by` a range touches, e.g. 2 months for 20 July to 10 August. */
export function periodsIn(
  range: { readonly from: string; readonly to: string },
  by: Grain,
): number {
  const length = Date.parse(range.to) - Date.parse(range.from);
  // A rolling range ("last 24 hours") starts mid-period, so its length counts.
  if (by === "minute") return Math.round(length / MINUTE_MS);
  if (by === "hour") return Math.round(length / (60 * MINUTE_MS));
  const startOf = (time: number) =>
    new Date(`${unitStart(new Date(time).toISOString().slice(0, 10), by)}T00:00:00Z`);
  const first = startOf(Date.parse(range.from));
  const last = startOf(Date.parse(range.to) - 1);
  if (by === "day" || by === "week")
    return (
      Math.round((last.getTime() - first.getTime()) / (by === "week" ? 7 * DAY_MS : DAY_MS)) + 1
    );
  const months =
    (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
    last.getUTCMonth() -
    first.getUTCMonth();
  return months / (by === "month" ? 1 : by === "quarter" ? 3 : 12) + 1;
}

/** A longer unit to shift by, and how many make it, for a span past `MAX_SHIFT`. */
const LONGER: Partial<Record<Grain, { readonly unit: Grain; readonly of: number }>> = {
  minute: { unit: "hour", of: 60 },
  hour: { unit: "day", of: 24 },
  day: { unit: "week", of: 7 },
};

/** How far back the range before `range` (instants, `to` exclusive) is, in periods of `by`. */
export function compareSpan(
  range: { readonly from: string; readonly to: string },
  by: Grain,
): CompareSpan | null {
  let span: CompareSpan = { amount: Math.max(1, periodsIn(range, by)), unit: by };
  while (span.amount > MAX_SHIFT) {
    const longer = LONGER[span.unit];
    if (!longer) return null;
    span = { amount: Math.ceil(span.amount / longer.of), unit: longer.unit };
  }
  return Number.isFinite(span.amount) ? span : null;
}

/** Coarser grains, in turn, for a range with too many periods to draw. */
const COARSER: readonly Grain[] = ["day", "week", "month", "quarter", "year"];

/** The finest grain from `by` up whose periods over the range are at most `points`. */
function fittingGrain(
  range: { readonly from: string; readonly to: string },
  by: Grain,
  points: number,
): Grain {
  if (periodsIn(range, by) <= points) return by;
  const coarser = COARSER.slice(COARSER.indexOf(by) + 1);
  return coarser.find((grain) => periodsIn(range, grain) <= points) ?? "year";
}

/** The instants a chart's own date condition covers, or null when it has none that reads as days. */
function ownDateRange(
  tile: Pick<AnalysisTile, "query">,
  catalog: DashboardDatasetFilters | undefined,
  now: Date,
) {
  const field = (name: string) => catalog?.filters.find((option) => option.name === name)?.field;
  const dateFilter = catalog?.dateFilter;
  if (!dateFilter) return null;
  const dated = (name: string) =>
    name === dateFilter || (field(name) !== undefined && field(name) === field(dateFilter));
  for (const filter of pairDayBounds(tile.query.filters ?? [], dated)) {
    const condition = dateConditionOf(filter);
    if (!condition?.date || !dated(condition.filter)) continue;
    const days =
      "relative" in condition.date
        ? relativeRangeDays(condition.date.relative, now, tile.query.timezone)
        : condition.date;
    return days && resolveDateRange(days, now);
  }
  return null;
}

/**
 * The grain a compared chart reads by and the span its previous period is
 * back by, over its own dates when it bounds them itself, else the dashboard's.
 * A range with more periods than the chart draws reads by a coarser grain, as
 * it does uncompared. Null when nothing bounds it.
 */
export function tileCompareSpan(
  tile: Pick<AnalysisTile, "query">,
  dateRange: DateRange | null,
  catalog: DashboardDatasetFilters | undefined,
  now: Date,
  points: number,
): { readonly by: Grain; readonly back: CompareSpan } | null {
  const { query } = tile;
  if (!query.by) return null;
  const range = dateRange ? resolveDateRange(dateRange, now) : ownDateRange(tile, catalog, now);
  if (!range) return null;
  // Calculations and conditions on results are about the periods they were set for.
  const fixed = query.calculations?.length || query.having?.length || query.limit !== undefined;
  const by = fixed ? query.by : fittingGrain(range, query.by, points);
  const back = compareSpan(range, by);
  return back && { by, back };
}
