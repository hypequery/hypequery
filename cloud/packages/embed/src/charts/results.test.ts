import { describe, expect, it } from "vitest";
import { CHART_TYPES } from "./types";
import { budgetOf, defaultPageSize } from "./kinds";
import { nextPeriod, periodTime } from "./results";
import { resultFields } from "./shape";

describe("the chart core's result rules", () => {
  it("page tables by 10 and pivots by 25, as their budgets say", () => {
    expect(defaultPageSize("table")).toBe(10);
    expect(defaultPageSize("pivot")).toBe(25);
    expect(budgetOf("table").pageSize).toBe(10);
    for (const type of CHART_TYPES) expect(defaultPageSize(type)).toBeGreaterThan(0);
  });

  it("order a result's fields as the gateway returns them", () => {
    expect(resultFields({ by: "month", dimensions: ["region"], measures: ["revenue"] })).toEqual([
      "period",
      "region",
      "revenue",
    ]);
    expect(resultFields({ by: null, measures: ["revenue"] })).toEqual(["revenue"]);
  });

  it("step periods across month, quarter and year ends", () => {
    const next = (value: string, grain: Parameters<typeof nextPeriod>[1]) =>
      new Date(nextPeriod(periodTime(value), grain)).toISOString();
    expect(next("2024-02-28", "day")).toBe("2024-02-29T00:00:00.000Z");
    expect(next("2024-12-30 00:00:00", "week")).toBe("2025-01-06T00:00:00.000Z");
    expect(next("2024-11-01", "quarter")).toBe("2025-02-01T00:00:00.000Z");
    expect(next("2024-01-01", "year")).toBe("2025-01-01T00:00:00.000Z");
    expect(next("2024-01-01T10:00:00+02:00", "hour")).toBe("2024-01-01T09:00:00.000Z");
  });
});
