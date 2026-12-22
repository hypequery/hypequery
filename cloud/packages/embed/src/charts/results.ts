/**
 * What a result's rows hold, shared by the views that draw them and the app's
 * tile runner that asks for them: the "Other" bucket and time periods.
 */

/** The category or series that holds everything past a chart's budget. */
export const OTHER = "Other";

/** A time grain a query groups by (`by`). */
export type PeriodGrain = "minute" | "hour" | "day" | "week" | "month" | "quarter" | "year";

/** A ClickHouse date or timestamp, as UTC milliseconds. */
export function periodTime(value: string) {
  const iso = value.replace(" ", "T");
  return Date.parse(
    /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.length === 10 ? `${iso}T00:00:00` : iso}Z`,
  );
}

/** The start of the period after `time`, for filling gaps, spotting partial periods and bounding a span. */
export function nextPeriod(time: number, grain: PeriodGrain): number {
  const date = new Date(time);
  if (grain === "minute") return time + 60_000;
  if (grain === "hour") return time + 3_600_000;
  if (grain === "day") return time + 86_400_000;
  if (grain === "week") return time + 7 * 86_400_000;
  const months = grain === "month" ? 1 : grain === "quarter" ? 3 : 12;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1);
}
