import { parseProtocolRelativeDateRange, type ProtocolRelativeDateUnit } from "@hypequery/protocol";
import { comparisonsOf, type QueryFilter } from "./document";
import { dateRangeLabel } from "./date-range";
import type { DashboardDatasetFilters } from "./filter-catalog";
import { comparisonFilter } from "./filters";

/**
 * A tile's own date condition: a timestamp filter bounded by a
 * relative range ("last 90 days", "this quarter", "year to date"), sent as
 * Core's `inDateRange` (RFC 0029) so it rolls forward on its own, or by fixed
 * days. Unlike the dashboard's date range, which the app resolves to instants,
 * the executor resolves a relative range at run time, in the query's
 * timezone (`query.timezone`, UTC when absent).
 */

/** A relative range in Core's grammar, or fixed days, both inclusive. */
export type TileDateRange =
  { readonly relative: string } | { readonly from: string; readonly to: string };

/** A date condition as the Filters tab edits it: the filter, and its range once picked. */
export type DateChip = { readonly filter: string; readonly date: TileDateRange | null };

export type RelativeDateUnit = ProtocolRelativeDateUnit;
export const RELATIVE_DATE_UNITS: readonly RelativeDateUnit[] = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
];

/**
 * The relative ranges the date menu offers, in Core's grammar. Their labels
 * are the dashboard's where they share one ("Last 30 days", "Year to date").
 */
export const RELATIVE_DATE_PRESETS: readonly string[] = [
  "today",
  "yesterday",
  "last 7 days",
  "last 30 days",
  "last 90 days",
  "last 12 months",
  "this week",
  "this month",
  "this quarter",
  "this year",
  "last week",
  "last month",
  "last quarter",
  "last year",
  "month to date",
  "quarter to date",
  "year to date",
];

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * How a relative range reads: "Last 90 days", "This quarter", "Previous
 * month" (`last month`: the whole month before this one), "Year to date".
 * A value outside the grammar reads as it is.
 */
export function relativeDateLabel(value: string): string {
  const range = parseProtocolRelativeDateRange(value);
  if (!range) return value;
  switch (range.kind) {
    case "today":
      return "Today";
    case "yesterday":
      return "Yesterday";
    case "this":
      return range.unit === "day" ? "Today" : `This ${range.unit}`;
    case "last":
      if (range.count === 1) return range.unit === "day" ? "Yesterday" : `Previous ${range.unit}`;
      return `Last ${range.count} ${range.unit}s`;
    case "toDate":
      return `${capital(range.unit)} to date`;
  }
}

/** How a tile's date range reads on its chip: "Last 90 days", or "2026-01-01 – 2026-01-31". */
export function tileDateRangeLabel(range: TileDateRange): string {
  return "relative" in range ? relativeDateLabel(range.relative) : dateRangeLabel(range);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const isoOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const timeOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
const isDay = (value: unknown): value is string =>
  typeof value === "string" && ISO_DAY.test(value) && isoOf(timeOf(value)) === value;

/** The day after `day`, as `YYYY-MM-DD`. */
const nextDay = (day: string) => isoOf(timeOf(day) + DAY_MS);

/**
 * The query filter for a date condition: `inDateRange` with the relative
 * range, which the executor resolves; or the days as `gte` the first and `lt`
 * the day after the last, which is how Core resolves a relative range too,
 * so both bound the same way and need the same operators (`gte`, `lt`). The
 * pair is one `and`, so it stays one condition inside an "any of" group.
 */
export function dateConditionFilter(filter: string, range: TileDateRange): QueryFilter {
  if ("relative" in range)
    return {
      kind: "comparison",
      operator: "inDateRange",
      left: { kind: "reference", name: filter },
      right: { kind: "literal", value: range.relative },
    };
  return {
    kind: "logical",
    operator: "and",
    operands: [
      comparisonFilter(filter, "gte", range.from),
      comparisonFilter(filter, "lt", nextDay(range.to)),
    ],
  };
}

/**
 * A query filter as a date condition, or null: an `inDateRange` with a range
 * in Core's grammar, or an `and` of exactly `gte` one day and `lt` a later
 * day on the same filter (as `dateConditionFilter` writes fixed days).
 */
export function dateConditionOf(filter: QueryFilter): DateChip | null {
  if (filter.kind === "comparison") {
    if (filter.operator !== "inDateRange" || !("right" in filter)) return null;
    const value = filter.right.value;
    return typeof value === "string" && parseProtocolRelativeDateRange(value)
      ? { filter: filter.left.name, date: { relative: value } }
      : null;
  }
  if (filter.operator !== "and" || filter.operands.length !== 2) return null;
  const [low, high] = filter.operands;
  if (low?.kind !== "comparison" || high?.kind !== "comparison") return null;
  if (low.operator !== "gte" || high.operator !== "lt") return null;
  if (!("right" in low) || !("right" in high) || low.left.name !== high.left.name) return null;
  const from = low.right.value;
  const end = high.right.value;
  if (!isDay(from) || !isDay(end) || end <= from) return null;
  return { filter: low.left.name, date: { from, to: isoOf(timeOf(end) - DAY_MS) } };
}

/**
 * Day bounds saved as two filters of the list (`gte` a day, `lt` a later
 * day, on one dated filter), as chat writes them, paired into the one `and`
 * that `dateConditionOf` reads as fixed days. The list is AND-ed, so the
 * pair means the same either way. A filter bounded more than once each way
 * is left as it is.
 */
export function pairDayBounds(
  filters: readonly QueryFilter[],
  dated: (name: string) => boolean,
): QueryFilter[] {
  const bound = (filter: QueryFilter, operator: "gte" | "lt") =>
    filter.kind === "comparison" &&
    filter.operator === operator &&
    "right" in filter &&
    isDay(filter.right.value) &&
    dated(filter.left.name)
      ? filter.left.name
      : null;
  const pairs = new Map<string, { low: number[]; high: number[] }>();
  filters.forEach((filter, at) => {
    for (const operator of ["gte", "lt"] as const) {
      const name = bound(filter, operator);
      if (!name) continue;
      const pair = pairs.get(name) ?? { low: [], high: [] };
      (operator === "gte" ? pair.low : pair.high).push(at);
      pairs.set(name, pair);
    }
  });
  const merged = new Map<number, QueryFilter>();
  const dropped = new Set<number>();
  for (const { low, high } of pairs.values()) {
    if (low.length !== 1 || high.length !== 1) continue;
    const [from, to] = [low[0]!, high[0]!];
    const paired: QueryFilter = {
      kind: "logical",
      operator: "and",
      operands: [filters[from]!, filters[to]!],
    };
    if (!dateConditionOf(paired)) continue;
    merged.set(Math.min(from, to), paired);
    dropped.add(Math.max(from, to));
  }
  return filters.flatMap((filter, at) => (dropped.has(at) ? [] : [merged.get(at) ?? filter]));
}

/** Whether a query's filters hold a relative range anywhere, which resolves by the day it runs. */
export function hasRelativeDates(filters: readonly QueryFilter[] | undefined): boolean {
  return (filters ?? []).some((filter) =>
    comparisonsOf(filter).some((comparison) => comparison.operator === "inDateRange"),
  );
}

/** Today's date in `timezone` (UTC when absent), as `YYYY-MM-DD`: the `T` of RFC 0029. */
export function todayIn(now: Date, timezone?: string | null): string {
  if (!timezone) return now.toISOString().slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** `day` moved `amount` units; months, quarters and years from the first of a month. */
function addUnits(day: string, unit: RelativeDateUnit, amount: number): string {
  const at = new Date(timeOf(day));
  if (unit === "day") return isoOf(at.getTime() + amount * DAY_MS);
  if (unit === "week") return isoOf(at.getTime() + amount * 7 * DAY_MS);
  const months = unit === "month" ? amount : unit === "quarter" ? amount * 3 : amount * 12;
  return isoOf(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + months, at.getUTCDate()));
}

/**
 * The first day of the unit holding `day`. Weeks start on Sunday, as Core's
 * `week` grain truncates; quarters are calendar quarters.
 */
export function unitStart(day: string, unit: RelativeDateUnit): string {
  const at = new Date(timeOf(day));
  const [y, m] = [at.getUTCFullYear(), at.getUTCMonth()];
  switch (unit) {
    case "day":
      return day;
    case "week":
      return isoOf(at.getTime() - at.getUTCDay() * DAY_MS);
    case "month":
      return isoOf(Date.UTC(y, m, 1));
    case "quarter":
      return isoOf(Date.UTC(y, m - (m % 3), 1));
    case "year":
      return isoOf(Date.UTC(y, 0, 1));
  }
}

/** Core clamps a start before this, the earliest date ClickHouse stores. */
const EARLIEST_DAY = "1900-01-01";

/**
 * The days a relative range covers today, both inclusive, as the executor
 * resolves it (RFC 0029 §2): `last` ranges are whole periods before the
 * current one ("last 7 days" ends yesterday), `this` covers the whole current
 * period, and "to date" ends today. Null for a value outside the grammar.
 * Only for showing which days; the query carries the range itself.
 */
export function relativeRangeDays(
  value: string,
  now: Date,
  timezone?: string | null,
): { from: string; to: string } | null {
  const range = parseProtocolRelativeDateRange(value);
  if (!range) return null;
  const today = todayIn(now, timezone);
  let start: string;
  let end: string;
  switch (range.kind) {
    case "today":
      [start, end] = [today, nextDay(today)];
      break;
    case "yesterday":
      [start, end] = [addUnits(today, "day", -1), today];
      break;
    case "this": {
      start = unitStart(today, range.unit);
      end = addUnits(start, range.unit, 1);
      break;
    }
    case "last": {
      end = unitStart(today, range.unit);
      start = addUnits(end, range.unit, -range.count);
      break;
    }
    case "toDate":
      [start, end] = [unitStart(today, range.unit), nextDay(today)];
      break;
  }
  return { from: start < EARLIEST_DAY ? EARLIEST_DAY : start, to: addUnits(end, "day", -1) };
}

/**
 * The filters a tile's own date condition can bound: each timestamp filter
 * that takes `gte` and `lt`, and whether it takes a relative range too. Core
 * resolves a relative range only on a time axis of the dataset (its time
 * field, or an alternate a tile may group by), so only those filters
 * (`dateFilter`, and `timeFilters` for `timeKeys`) offer one; any other
 * timestamp takes fixed days.
 */
export function tileDateFilters(
  catalog: DashboardDatasetFilters | undefined,
  timeKeys: readonly string[] = [],
): ReadonlyMap<string, { readonly relative: boolean }> {
  const axes = new Set<string>(catalog?.dateFilter ? [catalog.dateFilter] : []);
  for (const key of timeKeys) {
    const name = catalog?.timeFilters?.[key];
    if (name) axes.add(name);
  }
  const dated = new Map<string, { readonly relative: boolean }>();
  for (const option of catalog?.filters ?? [])
    if (
      option.type === "timestamp" &&
      option.operators.includes("gte") &&
      option.operators.includes("lt")
    )
      dated.set(option.name, { relative: axes.has(option.name) });
  return dated;
}
