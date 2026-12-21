import { describe, expect, it } from "vitest";
import type { QueryCalculation } from "../lib/calculations";
import {
  drawnValues,
  measureOptionsOf,
  optionReasons,
  optionSummary,
  ownedCalculations,
  withCompare,
  withShowAs,
  type OptionContext,
} from "./measure-options";

const context = (
  calculations: readonly QueryCalculation[],
  extra: Partial<OptionContext> = {},
): OptionContext => ({
  calculations,
  by: "month",
  timeField: true,
  taken: ["revenue", "orders", "region", "product"],
  shapes: new Map([
    ["revenue", { aggregation: "sum" }],
    ["orders", { aggregation: "count" }],
    ["basket", { aggregation: "avg" }],
  ]),
  count: calculations.length,
  compared: false,
  conditions: 0,
  limited: false,
  joined: false,
  ...extra,
});

describe("a measure's own options", () => {
  it("shows a measure another way, in place of the way it showed", () => {
    const running = withShowAs("revenue", "running", context([]));
    expect(running).toEqual([
      { name: "revenue_running_total", window: { measure: "revenue", cumulative: true } },
    ]);
    const rolling = withShowAs("revenue", "rolling", context(running));
    expect(rolling).toEqual([
      {
        name: "revenue_trailing",
        window: { measure: "revenue", trailing: { amount: 3, unit: "month" } },
      },
    ]);
    expect(measureOptionsOf(rolling, "revenue").showAs).toBe("rolling");
    expect(withShowAs("revenue", "value", context(rolling))).toEqual([]);
  });

  it("compares a measure, keeping a comparison chat made of others", () => {
    const shared: QueryCalculation = {
      name: "vs_previous",
      compare: { to: "previousPeriod", measures: ["revenue", "orders"] },
    };
    const next = withCompare("revenue", "previousYear", context([shared]));
    expect(next).toEqual([
      { name: "vs_previous", compare: { to: "previousPeriod", measures: ["orders"] } },
      { name: "vs_previous_2", compare: { to: "previousYear", measures: ["revenue"] } },
    ]);
    expect(measureOptionsOf(next, "revenue").compare).toBe("previousYear");
    // Alone in its comparison, a measure keeps it, only its period changing.
    expect(withCompare("revenue", "previousPeriod", context(next))).toEqual([
      next[0],
      { name: "vs_previous_2", compare: { to: "previousPeriod", measures: ["revenue"] } },
    ]);
    expect(withCompare("revenue", null, context(next))).toEqual([next[0]]);
  });

  it("takes one option at a time, and says why the others wait", () => {
    const compared = withCompare("revenue", "previousPeriod", context([]));
    const reasons = optionReasons("revenue", context(compared));
    expect(reasons.showAs.running).toBe("Set Compare to None first.");
    expect(reasons.compare).toBeNull();
    // Core's own rules: an average can't be added up over time, and time needs a grain.
    expect(optionReasons("basket", context([])).showAs.running).toMatch(/can't be added up/);
    expect(optionReasons("revenue", context([], { by: null })).compare).toMatch(/time grain/);
    expect(optionReasons("revenue", context([], { joined: true })).compare).toMatch(
      /related dataset/,
    );
  });

  it("says what's set on the chip", () => {
    const summary = (calculations: readonly QueryCalculation[], column = "revenue") =>
      optionSummary(measureOptionsOf(calculations, column), "month");
    expect(summary([])).toBeNull();
    expect(summary(withShowAs("revenue", "rolling", context([])))).toBe("3-month rolling");
    expect(summary(withShowAs("revenue", "share", context([])))).toBe("% of total");
    expect(summary(withCompare("revenue", "previousPeriod", context([])))).toBe(
      "vs previous month",
    );
  });

  it("draws each measure as its options show it, and nothing else they make", () => {
    const calculations: QueryCalculation[] = [
      { name: "revenue_running_total", window: { measure: "revenue", cumulative: true } },
      { name: "vs_previous", compare: { to: "previousPeriod", measures: ["orders"] } },
      { name: "ratio", formula: { op: "divide", args: ["revenue", "orders"] } },
      { name: "revenue_rank", rank: { measure: "revenue" } },
    ];
    expect(drawnValues(["revenue", "orders"], calculations)).toEqual([
      "revenue_running_total",
      "orders",
      "orders_previous",
      "ratio",
    ]);
    // Ratios and ranks are chips of their own; the options hold the rest.
    expect([...ownedCalculations(calculations, ["revenue", "orders"])].sort()).toEqual([
      "revenue_running_total",
      "vs_previous",
    ]);
  });
});
