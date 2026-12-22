import { nextPeriod as periodAfter, periodTime } from "@hypequery/embed/internal/charts";
import type { TileFilter } from "@/lib/analyses/document";
import { comparisonFilter } from "@/lib/analyses/filters";
import type { DashboardDatasetFilters } from "./tile-query";
import type { Grain, TilePlan } from "./tile-runner";

/** The period maths the tile runner steps and bounds its over-time queries by. */

/** Grains coarsest last, as the gateway takes them. */
export const GRAINS: readonly Grain[] = ["day", "week", "month", "quarter", "year"];
const GRAIN_MS: Readonly<Record<Grain, number>> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30.44 * 86_400_000,
  quarter: 91.31 * 86_400_000,
  year: 365.25 * 86_400_000,
};

/** The period after `period` at a grain, as a day: the chart core's step from the period's date. */
export function nextPeriod(period: string, grain: Grain) {
  return new Date(periodAfter(periodTime(period.slice(0, 10)), grain)).toISOString();
}

/**
 * A filter on the time the periods span: by the dataset's date filter, or
 * with a `timeKey`, by the filter bounding that time field, since the periods
 * are its buckets. Null without one.
 */
export function periodSpan(
  catalog: DashboardDatasetFilters | undefined,
  periods: readonly unknown[],
  grain: Grain,
  timeKey?: string,
): TileFilter[] | null {
  const name = timeKey ? catalog?.timeFilters?.[timeKey] : catalog?.dateFilter;
  const sorted = periods
    .map(String)
    .filter((value) => /^\d{4}-\d{2}-\d{2}/.test(value))
    .sort();
  if (!name || !sorted.length) return null;
  return [
    comparisonFilter(name, "gte", new Date(`${sorted[0]!.slice(0, 10)}T00:00:00Z`).toISOString()),
    comparisonFilter(name, "lt", nextPeriod(sorted.at(-1)!, grain)),
  ];
}

/** Periods a range holds at a grain, or null when nothing bounds it. */
export function periodCount(range: TilePlan["range"], grain: Grain) {
  if (!range) return null;
  const span = Date.parse(range.to) - Date.parse(range.from);
  return Number.isFinite(span) ? Math.ceil(span / GRAIN_MS[grain]) : null;
}

/** The finest grain from `grain` up whose periods over the range fit the budget. */
export function fittingGrain(range: TilePlan["range"], grain: Grain, points: number): Grain {
  let index = Math.max(0, GRAINS.indexOf(grain));
  while (index < GRAINS.length - 1) {
    const count = periodCount(range, GRAINS[index]!);
    if (count === null || count <= points) break;
    index += 1;
  }
  return GRAINS[index] ?? grain;
}
