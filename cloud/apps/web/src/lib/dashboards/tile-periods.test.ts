import { nextPeriod, periodTime } from "@hypequery/embed/internal/charts";
import { describe, expect, it } from "vitest";

type Grain = "day" | "week" | "month" | "quarter" | "year";

/** The tile runner's own period step before it used the chart core's: the reference. */
function serverNextPeriod(period: string, grain: Grain) {
  const [y, m, d] = period.slice(0, 10).split("-").map(Number) as [number, number, number];
  const date =
    grain === "year"
      ? Date.UTC(y + 1, 0, 1)
      : grain === "quarter"
        ? Date.UTC(y, m + 2, 1)
        : grain === "month"
          ? Date.UTC(y, m, 1)
          : Date.UTC(y, m - 1, d + (grain === "week" ? 7 : 1));
  return new Date(date).toISOString();
}

const shared = (period: string, grain: Grain) =>
  new Date(nextPeriod(periodTime(period.slice(0, 10)), grain)).toISOString();

/** Every day from 2023 through 2028, leap days and year ends included. */
const days = Array.from({ length: 6 * 366 }, (_, index) =>
  new Date(Date.UTC(2023, 0, 1 + index)).toISOString().slice(0, 10),
);

describe("the next period, server and chart core", () => {
  it("agree on day and week boundaries for every day, as dates and as timestamps", () => {
    for (const day of days)
      for (const grain of ["day", "week"] as const) {
        expect(shared(day, grain)).toBe(serverNextPeriod(day, grain));
        expect(shared(`${day} 00:00:00`, grain)).toBe(serverNextPeriod(`${day} 00:00:00`, grain));
      }
  });

  it("agree on the periods ClickHouse starts months, quarters and years at", () => {
    const starts = (test: (day: string) => boolean) => days.filter(test);
    for (const day of starts((day) => day.endsWith("-01")))
      expect(shared(day, "month")).toBe(serverNextPeriod(day, "month"));
    for (const day of starts((day) => /-(01|04|07|10)-01$/.test(day)))
      expect(shared(day, "quarter")).toBe(serverNextPeriod(day, "quarter"));
    for (const day of starts((day) => day.endsWith("-01-01")))
      expect(shared(day, "year")).toBe(serverNextPeriod(day, "year"));
  });
});
