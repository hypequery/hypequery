import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChartSpec } from "../../protocol";
import { chooseChart } from "../chart-rules";
import { cartesianLayout, drawsSeparately } from "./cartesian-layout";

/** Two regions stacked by month, each beside its previous month. */
const rows = ["2026-01-01", "2026-02-01", "2026-03-01"].flatMap((period) => [
  { period, region: "EU", revenue: 100, revenue_previous: 90 },
  { period, region: "US", revenue: 100, revenue_previous: 90 },
]);
const stacked = (stack: "stacked" | "percent"): ChartSpec => ({
  type: "area",
  stack,
  x: "period",
  y: ["revenue", "revenue_previous"],
  series: "region",
  previous: { revenue_previous: { of: "revenue", period: "previous month" } },
});

describe("earlier periods on a stacked chart", () => {
  it("leave them out of the stack's totals, which the axis reaches", () => {
    const layout = cartesianLayout(stacked("stacked"), rows, "month");
    // The stack is 200 a month; the previous months (90 each) are lines over it.
    expect(layout.left.domain[1]).toBeGreaterThanOrEqual(200);
    expect(layout.left.domain[1]).toBeLessThan(300);
    expect(layout.marks.filter((mark) => mark.dash)).toHaveLength(2);
  });

  it("reach an earlier period's own value when it is above the stack", () => {
    const high = rows.map((row) => ({ ...row, revenue_previous: 450 }));
    expect(
      cartesianLayout(stacked("stacked"), high, "month").left.domain[1],
    ).toBeGreaterThanOrEqual(450);
  });

  it("leave the overlay off a 100% stack, whose axis is shares", () => {
    const layout = cartesianLayout(stacked("percent"), rows, "month");
    expect(layout.left.domain).toEqual([0, 1]);
    expect(layout.marks.map((mark) => mark.series.measure)).toEqual(["revenue", "revenue"]);
  });
});

describe("a chat answer that compares periods (B1)", () => {
  const monthly = ["2026-01-01", "2026-02-01", "2026-03-01"].map((period, index) => ({
    period,
    mau: 100 + index * 10,
    mau_previous: 90 + index * 10,
    mau_change_pct: 0.1,
  }));
  const query = {
    measures: ["mau"],
    by: "month",
    calculations: [{ name: "mom", compare: { to: "previousPeriod" as const, measures: ["mau"] } }],
  };

  it("draws bars, the previous month dashed in their colour, and % change on the right", () => {
    const spec = chooseChart(query, { type: "bar", y: ["mau", "mau_change_pct"] });
    const layout = cartesianLayout(spec, monthly, "month");
    const [bars, previous, change] = layout.marks;
    expect(bars).toMatchObject({ kind: "bar", axis: "left" });
    expect(previous).toMatchObject({ kind: "line", axis: "left", color: bars!.color });
    expect(previous!.dash).toBeDefined();
    expect(change).toMatchObject({ series: { measure: "mau_change_pct" }, axis: "right" });
  });

  it("draws a line with its year-earlier line dashed", () => {
    const yearly = {
      ...query,
      by: "week",
      calculations: [{ name: "yoy", compare: { to: "previousYear" as const, measures: ["mau"] } }],
    };
    const spec = chooseChart(yearly, { type: "line", y: ["mau"] });
    const layout = cartesianLayout(spec, monthly, "week");
    expect(layout.marks.map((mark) => [mark.series.measure, mark.kind, !!mark.dash])).toEqual([
      ["mau", "line", false],
      ["mau_previous", "line", true],
    ]);
  });
});

describe("a share across categories (B2)", () => {
  const rows = [
    { device_type: "desktop", events: 100, events_share: 0.5 },
    { device_type: "mobile", events: 60, events_share: 0.3 },
    { device_type: "tablet", events: 40, events_share: 0.2 },
  ];
  const query = {
    dimensions: ["device_type"],
    measures: ["events"],
    calculations: [{ name: "events_share", share: { measure: "events" } }],
  };

  it("draws a combo's line as a second bar series on the % axis, not a trend line", () => {
    const layout = cartesianLayout(chooseChart(query, { type: "combo" }), rows, undefined);
    expect(layout.marks.map((mark) => [mark.series.measure, mark.kind, mark.axis])).toEqual([
      ["events", "bar", "left"],
      ["events_share", "bar", "right"],
    ]);
  });

  it("keeps a combo's line over time", () => {
    const monthly = rows.map((row, index) => ({ ...row, period: `2026-0${index + 1}-01` }));
    const spec = chooseChart({ ...query, dimensions: [], by: "month" }, { type: "combo" });
    const layout = cartesianLayout(spec, monthly, "month");
    expect(layout.marks.map((mark) => mark.kind)).toEqual(["bar", "line"]);
  });
});

describe("a change into a period still running (B3)", () => {
  afterEach(() => void vi.useRealTimers());
  const rows = ["2026-09-01", "2026-10-01", "2026-11-01"].map((period, index) => ({
    period,
    mau: index === 2 ? 0 : 100,
    mau_previous: index === 0 ? null : 100,
    mau_change_pct: index === 0 ? null : index === 2 ? -1 : 0,
  }));
  const spec = chooseChart(
    {
      measures: ["mau"],
      by: "month",
      calculations: [
        { name: "mom", compare: { to: "previousPeriod" as const, measures: ["mau"] } },
      ],
    },
    { type: "bar", y: ["mau", "mau_change_pct"] },
  );
  const changeAt = (layout: ReturnType<typeof cartesianLayout>) => {
    const key = layout.marks.find((mark) => mark.series.measure === "mau_change_pct")!.series.key;
    return layout.points.map((point) => point[key]);
  };

  it("leaves the running period's % change off the chart, not a -100% drop", () => {
    vi.useFakeTimers({ now: new Date("2026-11-03T12:00:00Z") });
    const layout = cartesianLayout(spec, rows, "month");
    expect(layout.partialAt).toBe("2026-11-01");
    expect(changeAt(layout)).toEqual([null, 0, null]);
    expect(layout.right?.domain[0]).toBeGreaterThan(-1);
  });

  it("draws it once the period has ended", () => {
    vi.useFakeTimers({ now: new Date("2026-12-03T12:00:00Z") });
    expect(changeAt(cartesianLayout(spec, rows, "month"))).toEqual([null, 0, -1]);
  });
});

describe("a count's axis (B9)", () => {
  const days = (values: readonly number[]) =>
    values.map((subscriptions, index) => ({
      period: `2026-09-${String(20 + index).padStart(2, "0")}`,
      subscriptions,
    }));
  const spec: ChartSpec = { type: "line", x: "period", y: ["subscriptions"] };

  it("has whole-number ticks when every value is zero", () => {
    const { left } = cartesianLayout(spec, days([0, 0, 0, 0]), "day");
    expect(left.ticks).toEqual([0, 1]);
    expect(left.domain).toEqual([0, 1]);
  });

  it("has whole-number ticks for small counts, and keeps fractions for values that have them", () => {
    expect(cartesianLayout(spec, days([0, 1, 3, 2]), "day").left.ticks).toEqual([0, 1, 2, 3]);
    expect(cartesianLayout(spec, days([0, 10, 4]), "day").left.ticks).toEqual([0, 5, 10]);
    expect(cartesianLayout(spec, days([0, 0.4, 1]), "day").left.ticks).toContain(0.25);
  });
});

describe("several measures on one chart", () => {
  const rows = [
    { country: "US", accounts: 76, sessions: 48 },
    { country: "CA", accounts: 69, sessions: 62 },
  ];
  const spec: ChartSpec = { type: "bar", x: "country", y: ["accounts", "sessions"] };

  it("draws two counts together when only one has a format", () => {
    const formats = { accounts: { kind: "number" as const, decimals: 0 } };
    expect(drawsSeparately({ ...spec, formats }, rows)).toBe(false);
  });

  it("draws them apart when they count different things, unless asked for one chart", () => {
    const formats = { accounts: { kind: "currency" as const, currency: "USD" } };
    expect(drawsSeparately({ ...spec, formats }, rows)).toBe(true);
    expect(drawsSeparately({ ...spec, formats, layout: "overlay" }, rows)).toBe(false);
  });

  it("draws them apart when asked, whatever their scales", () => {
    expect(drawsSeparately({ ...spec, layout: "small-multiples" }, rows)).toBe(true);
  });
});
