import type { z } from "zod";
import type { AnalysisTile, dateRangeSchema } from "./document";

/** A dashboard's date range: presets, resolving to instants and days, labels, panning. */

export type DateRange = z.infer<typeof dateRangeSchema>;
export type DatePreset = Extract<DateRange, { preset: string }>["preset"];

/** What each date preset reads as (`DATE_PRESET_NAMES`, in the document). */
export const DATE_PRESETS: Readonly<Record<DatePreset, string>> = {
  "last-hour": "Last hour",
  "last-24-hours": "Last 24 hours",
  today: "Today",
  "last-7-days": "Last 7 days",
  "last-30-days": "Last 30 days",
  "last-90-days": "Last 90 days",
  "month-to-date": "Month to date",
  "quarter-to-date": "This quarter",
  "year-to-date": "Year to date",
  "last-12-months": "Last 12 months",
};

const day = (year: number, month: number, date: number) =>
  new Date(Date.UTC(year, month, date)).toISOString();

/** The start of the minute `minutes` before `now`, so a rolling range is stable within a minute. */
function minuteBefore(now: Date, minutes: number) {
  const at = new Date(now.getTime() - minutes * 60_000);
  at.setUTCSeconds(0, 0);
  return at.toISOString();
}

/** A date range as UTC instants: from inclusive, to exclusive (the start of the next day). */
export function resolveDateRange(range: DateRange, now: Date): { from: string; to: string } {
  const [y, m, d] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  if ("from" in range) {
    const [fy, fm, fd] = range.from.split("-").map(Number) as [number, number, number];
    const [ty, tm, td] = range.to.split("-").map(Number) as [number, number, number];
    return { from: day(fy, fm - 1, fd), to: day(ty, tm - 1, td + 1) };
  }
  const to = day(y, m, d + 1);
  switch (range.preset) {
    // Rolling windows end now, to the minute, rather than at a day's edge.
    case "last-hour":
      return { from: minuteBefore(now, 60), to: minuteBefore(now, -1) };
    case "last-24-hours":
      return { from: minuteBefore(now, 24 * 60), to: minuteBefore(now, -1) };
    case "today":
      return { from: day(y, m, d), to };
    case "last-7-days":
      return { from: day(y, m, d - 6), to };
    case "last-30-days":
      return { from: day(y, m, d - 29), to };
    case "last-90-days":
      return { from: day(y, m, d - 89), to };
    case "month-to-date":
      return { from: day(y, m, 1), to };
    case "quarter-to-date":
      return { from: day(y, m - (m % 3), 1), to };
    case "year-to-date":
      return { from: day(y, 0, 1), to };
    case "last-12-months":
      return { from: day(y - 1, m, d + 1), to };
  }
}

const isoDay = (instant: string) => instant.slice(0, 10);

/** A date range as the days it covers, both inclusive, for the date menu. */
export function dateRangeDays(range: DateRange, now: Date): { from: string; to: string } {
  if ("from" in range) return { from: range.from, to: range.to };
  const { from, to } = resolveDateRange(range, now);
  // `to` is exclusive and not always midnight ("last hour"), so the last
  // covered day is the one holding the instant just before it.
  const last = new Date(Date.parse(to) - 1);
  return { from: isoDay(from), to: isoDay(last.toISOString()) };
}

/**
 * The quarter before this one, as days. The document has no "last quarter"
 * preset, so the date menu applies it as this concrete range.
 */
export function lastQuarter(now: Date): { from: string; to: string } {
  const [y, m] = [now.getUTCFullYear(), now.getUTCMonth()];
  const start = m - (m % 3) - 3;
  return { from: isoDay(day(y, start, 1)), to: isoDay(day(y, start + 3, 0)) };
}

export function dateRangeLabel(range: DateRange) {
  if ("preset" in range) return DATE_PRESETS[range.preset] ?? range.preset;
  return range.from === range.to ? range.from : `${range.from} – ${range.to}`;
}

/**
 * The days a run of periods covers, both inclusive, for zooming the date
 * range to what was dragged across a chart: from the first period's start to
 * the last one's end at its grain ("2026-04-01" by month ends 30 April).
 */
export function periodDays(
  first: string,
  last: string,
  grain: AnalysisTile["query"]["by"],
): { from: string; to: string } | null {
  const from = first.slice(0, 10);
  const start = last.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const end =
    grain === "week"
      ? day(y, m - 1, d + 6)
      : grain === "month"
        ? day(y, m, 0)
        : grain === "quarter"
          ? day(y, m + 2, 0)
          : grain === "year"
            ? day(y, 12, 0)
            : day(y, m - 1, d);
  const to = isoDay(end);
  return from <= to ? { from, to } : { from: to, to: from };
}

/**
 * A date range panned or zoomed: earlier or later by its own length,
 * twice as long around its middle, or half as long. Always concrete days, so
 * a preset ("last 30 days") becomes the 30 days before it.
 */
export function shiftRange(
  range: DateRange,
  now: Date,
  move: "earlier" | "later" | "out" | "in",
): { from: string; to: string } {
  const { from, to } = dateRangeDays(range, now);
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const dayMs = 86_400_000;
  const length = Math.round((end - start) / dayMs) + 1;
  const at = (time: number) => isoDay(new Date(time).toISOString());
  if (move === "earlier") return { from: at(start - length * dayMs), to: at(end - length * dayMs) };
  if (move === "later") return { from: at(start + length * dayMs), to: at(end + length * dayMs) };
  if (move === "out") {
    const pad = Math.ceil(length / 2);
    return { from: at(start - pad * dayMs), to: at(end + pad * dayMs) };
  }
  const trim = Math.floor((length - 1) / 4);
  return { from: at(start + trim * dayMs), to: at(end - trim * dayMs) };
}

/**
 * The range a comparison reads beside `range`, as days: the same length just
 * before it, or the same days a year earlier.
 */
export function previousRange(
  range: DateRange,
  now: Date,
  compare: "previous-period" | "previous-year",
): { from: string; to: string } {
  if (compare === "previous-period") return shiftRange(range, now, "earlier");
  const { from, to } = dateRangeDays(range, now);
  const yearEarlier = (iso: string) => {
    const at = new Date(`${iso}T00:00:00Z`);
    at.setUTCFullYear(at.getUTCFullYear() - 1);
    return isoDay(at.toISOString());
  };
  return { from: yearEarlier(from), to: yearEarlier(to) };
}
