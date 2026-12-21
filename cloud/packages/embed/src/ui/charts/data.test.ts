import { describe, expect, it } from "vitest";
import {
  MAX_CATEGORIES,
  MAX_SERIES,
  chartData,
  chartSummary,
  niceTicks,
  percentScale,
} from "./data";

const time = { time: true } as const;

describe("chart data", () => {
  it("puts axis ticks on round numbers", () => {
    expect(niceTicks(0, 27_400_000)).toEqual([0, 10_000_000, 20_000_000, 30_000_000]);
    expect(niceTicks(0, 0.93)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
  });

  it("draws the largest few series by name and sums the rest as Other", () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
      period: "2026-01-01",
      area: `Area ${index}`,
      revenue: index + 1,
    }));
    const { series, points } = chartData(
      { type: "line", x: "period", y: ["revenue"], series: "area" },
      rows,
      time,
    );
    expect(series.map((entry) => entry.name)).toEqual([
      ...Array.from({ length: MAX_SERIES }, (_, index) => `Area ${19 - index}`),
      "Other",
    ]);
    // 1 + 2 + … + 14: everything not drawn by name.
    expect(points[0]!.other).toBe(105);
  });

  it("runs time left to right, leaves gaps for missing periods and marks a running one", () => {
    const { points, partial } = chartData(
      { type: "line", x: "period", y: ["trips"] },
      [
        { period: "2026-03-01 00:00:00", trips: 3 },
        { period: "2026-01-01 00:00:00", trips: 1 },
      ],
      { time: true, grain: "month", now: Date.UTC(2026, 2, 15) },
    );
    expect(points.map((point) => [point.x, point.s0 ?? null])).toEqual([
      ["2026-01-01 00:00:00", 1],
      ["2026-02-01 00:00:00", null],
      ["2026-03-01 00:00:00", 3],
    ]);
    expect(partial).toBe(true);
  });

  it("names series by the data model's labels and treats missing values as gaps", () => {
    const { series, points } = chartData(
      { type: "line", x: "period", y: ["avg_fare"], labels: { avg_fare: "Average fare" } },
      [
        { period: "2026-01-01", avg_fare: "14.5" },
        { period: "2026-01-02", avg_fare: null },
      ],
      time,
    );
    expect(series[0]!.name).toBe("Average fare");
    expect(points.map((point) => point.s0)).toEqual([14.5, null]);
  });

  it("sorts categories by value and keeps the top few", () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({ area: `A${index}`, revenue: index }));
    const { points, hidden } = chartData({ type: "bar", x: "area", y: ["revenue"] }, rows, {
      time: false,
    });
    expect(points).toHaveLength(MAX_CATEGORIES);
    expect(points[0]!.x).toBe("A29");
    expect(hidden).toBe(30 - MAX_CATEGORIES);
  });

  it("reads percents stored as whole numbers as percents", () => {
    expect(percentScale([{ rate: 85 }, { rate: 92 }], "rate", { kind: "percent" })).toBe(0.01);
    expect(percentScale([{ rate: 0.85 }], "rate", { kind: "percent" })).toBe(1);
  });

  it("leaves computed ratios as fractions: +240% stays +240%", () => {
    const rows = [{ change: 2.4 }, { change: -1.6 }];
    expect(percentScale(rows, "change", { kind: "percent", fraction: true })).toBe(1);
    const spec = {
      type: "line",
      x: "period",
      y: ["change"],
      formats: { change: { kind: "percent", fraction: true } },
    } as const;
    const data = chartData(spec, [{ period: "2026-01-01", change: 2.4 }], { time: true });
    expect(data.points[0]![data.series[0]!.key]).toBe(2.4);
  });

  it("summarizes the chart for assistive technology", () => {
    const spec = { type: "line" as const, x: "period", y: ["trips"] };
    const data = chartData(
      spec,
      [
        { period: "2026-01-01", trips: 1 },
        { period: "2026-02-01", trips: 4 },
      ],
      time,
    );
    expect(chartSummary(spec, data, "month")).toContain("highest 4");
  });
});
