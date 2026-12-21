import { describe, expect, it } from "vitest";
import { chooseChart } from "./chart-rules";

describe("chart rules", () => {
  it.each([
    [{ measures: ["revenue"] }, { type: "kpi", y: ["revenue"] }],
    [
      { measures: ["revenue"], by: "week" },
      { type: "line", x: "period", y: ["revenue"] },
    ],
    [
      { measures: ["revenue"], dimensions: ["carrier"], by: "week" },
      { type: "line", x: "period", y: ["revenue"], series: "carrier" },
    ],
    [
      { measures: ["revenue"], dimensions: ["carrier"] },
      { type: "bar", x: "carrier", y: ["revenue"] },
    ],
    [
      { measures: ["revenue"], dimensions: ["carrier", "region"] },
      { type: "stacked-bar", x: "carrier", series: "region", y: ["revenue"] },
    ],
    [{ measures: ["a", "b"], dimensions: ["carrier", "region"] }, { type: "table" }],
    [{ dimensions: ["carrier"] }, { type: "table" }],
    [{ measures: ["revenue"], dimensions: ["carrier", "region"], by: "week" }, { type: "table" }],
    [{ measures: ["a", "b"], dimensions: ["carrier"], by: "week" }, { type: "table" }],
    [
      { measures: ["a", "b"], by: "week" },
      { type: "line", x: "period", y: ["a", "b"] },
    ],
  ])("picks a chart from the query's shape: %j", (query, expected) => {
    expect(chooseChart(query)).toEqual(expected);
  });

  it("keeps a hint only when it fits the shape", () => {
    expect(chooseChart({ measures: ["revenue"], by: "month" }, { type: "area" }).type).toBe("area");
    // A KPI can't show a trend; the rule wins.
    expect(chooseChart({ measures: ["revenue"], by: "month" }, { type: "kpi" }).type).toBe("line");
    // Over time with a comparison, it shows the latest period and its change (AN-V1).
    expect(
      chooseChart(
        {
          measures: ["revenue"],
          by: "month",
          calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
        },
        { type: "kpi" },
      ).type,
    ).toBe("kpi");
    expect(chooseChart({ measures: ["revenue"] }, { type: "line" }).type).toBe("kpi");
    expect(
      chooseChart({ measures: ["revenue"], dimensions: ["carrier"] }, { type: "table" }),
    ).toEqual({ type: "table" });
    // A comparison is kept only with the query's calculation for it.
    expect(
      chooseChart({ measures: ["revenue"], by: "month" }, { compare: "previous-year" }),
    ).not.toHaveProperty("compare");
  });

  it("charts transformed output instead of its input measures", () => {
    expect(
      chooseChart({
        measures: ["events", "users"],
        transforms: [
          {
            op: "derive",
            name: "events_per_user",
            operator: "divide",
            left: "events",
            right: "users",
          },
        ],
      }),
    ).toEqual({ type: "kpi", y: ["events_per_user"] });
    expect(
      chooseChart({
        dimensions: ["quarter", "plan"],
        measures: ["revenue"],
        transforms: [
          {
            op: "compare",
            periodField: "quarter",
            current: "2026-Q3",
            previous: "2026-Q2",
            measures: ["revenue"],
            groupBy: ["plan"],
          },
        ],
      }),
    ).toEqual({
      type: "bar",
      x: "plan",
      y: ["revenue_current", "revenue_previous", "revenue_change", "revenue_change_percent"],
      formats: { revenue_change_percent: { kind: "percent", decimals: 1, fraction: true } },
    });
  });

  it("formats transformed output as the measures it comes from", () => {
    const usd = { kind: "currency", currency: "USD" } as const;
    const shape = {
      timeDimensions: new Set<string>(),
      formats: { revenue: usd, cost: usd, users: { kind: "number" } as const },
    };
    const compared = chooseChart(
      {
        dimensions: ["plan"],
        measures: ["revenue"],
        by: "month",
        transforms: [
          {
            op: "compare",
            periodField: "period",
            current: "2026-02-01",
            previous: "2026-01-01",
            measures: ["revenue"],
            groupBy: ["plan"],
          },
        ],
      },
      undefined,
      shape,
    );
    expect(compared.format).toEqual(usd);
    expect(compared.formats).toEqual({
      revenue_current: usd,
      revenue_previous: usd,
      revenue_change: usd,
      revenue_change_percent: { kind: "percent", decimals: 1, fraction: true },
    });
    const derived = (operator: "subtract" | "divide", right: string) =>
      chooseChart(
        {
          measures: ["revenue", right],
          transforms: [{ op: "derive", name: "out", operator, left: "revenue", right }],
        },
        undefined,
        shape,
      );
    expect(derived("subtract", "cost")).toMatchObject({ format: usd, formats: { out: usd } });
    expect(derived("divide", "users")).not.toHaveProperty("format");
    expect(derived("subtract", "users").formats).not.toHaveProperty("out");
  });
});

describe("charts over calculations (AN-V1)", () => {
  const usd = { kind: "currency" as const, currency: "USD" };
  const shape = {
    timeDimensions: new Set<string>(),
    formats: { revenue: usd },
    labels: { revenue: "Revenue" },
  };
  const mom = {
    measures: ["revenue"],
    by: "month",
    calculations: [
      { name: "mom", compare: { to: "previousPeriod" as const, measures: ["revenue"] } },
      {
        name: "revenue_last_year",
        shift: { measure: "revenue", amount: 12, unit: "month" as const },
      },
      { name: "revenue_rank", rank: { measure: "revenue" } },
    ],
  };

  it("draws a measure with its earlier periods and % change, and knows which is which", () => {
    const chart = chooseChart(mom, undefined, shape);
    expect(chart.y).toEqual([
      "revenue",
      "revenue_previous",
      "revenue_change_pct",
      "revenue_last_year",
    ]);
    expect(chart.previous).toEqual({
      revenue_previous: { of: "revenue", period: "previous month" },
      revenue_last_year: { of: "revenue", period: "previous year" },
    });
    expect(chart.labels).toMatchObject({
      revenue: "Revenue",
      revenue_previous: "Revenue (previous month)",
      revenue_change: "Revenue change",
      revenue_change_pct: "Revenue % change",
      revenue_last_year: "Revenue (previous year)",
      revenue_rank: "Revenue rank",
    });
    // Every value column reads in its format, the ones the chart leaves to the table too.
    expect(chart.formats).toMatchObject({
      revenue_previous: usd,
      revenue_change: { ...usd, signed: true },
      revenue_change_pct: { kind: "percent", decimals: 1, signed: true },
      revenue_rank: { kind: "number", decimals: 0 },
    });
  });

  it("keeps a y over any value column, calculation columns included, and drops one that isn't", () => {
    expect(chooseChart(mom, { y: ["revenue_change_pct"] }).y).toEqual(["revenue_change_pct"]);
    // A measure named fresh brings its earlier periods (B1): the query compares them.
    expect(chooseChart(mom, { y: ["revenue", "revenue_rank"] }).y).toEqual([
      "revenue",
      "revenue_previous",
      "revenue_last_year",
      "revenue_rank",
    ]);
    // A chart that carries its `previous` keeps the ones it carries, and only those.
    expect(
      chooseChart(mom, {
        y: ["revenue", "revenue_rank"],
        previous: { revenue_last_year: { of: "revenue", period: "previous year" } },
      }).y,
    ).toEqual(["revenue", "revenue_last_year", "revenue_rank"]);
    expect(chooseChart(mom, { y: ["revenue", "profit"] }).y).toContain("revenue_previous");
    // A previous column drawn without its measure isn't an overlay.
    expect(chooseChart(mom, { y: ["revenue_previous"] })).not.toHaveProperty("previous");
  });

  it("draws a comparison from the query's own calculation, and only then", () => {
    const year = chooseChart(mom, { compare: "previous-year", layout: "overlay" });
    expect(year).toMatchObject({
      compare: "previous-year",
      layout: "overlay",
      y: ["revenue", "revenue_last_year"],
      previous: { revenue_last_year: { of: "revenue", period: "previous year" } },
    });
    const period = chooseChart(mom, { compare: "previous-period" });
    expect(period.y).toEqual(["revenue", "revenue_previous"]);
    expect(Object.keys(period.previous ?? {})).toEqual(["revenue_previous"]);
    const plain = chooseChart(
      { measures: ["revenue"], by: "month" },
      { compare: "previous-period" },
    );
    expect(plain).not.toHaveProperty("compare");
    expect(plain).not.toHaveProperty("previous");
  });

  it("gives a number each measure once, its earlier values as its change", () => {
    expect(chooseChart(mom, { type: "kpi" })).toMatchObject({
      type: "kpi",
      y: ["revenue"],
      previous: {
        revenue_previous: { of: "revenue", period: "previous month" },
        revenue_last_year: { of: "revenue", period: "previous year" },
      },
    });
    const yearly = chooseChart(mom, { type: "kpi", compare: "previous-year" });
    expect(yearly.y).toEqual(["revenue"]);
    expect(Object.keys(yearly.previous ?? {})).toEqual(["revenue_last_year"]);
  });

  it("keeps a measure's companions in shape when the type switches (line → number → line)", () => {
    const monthly = {
      measures: ["revenue"],
      by: "month" as const,
      calculations: [
        { name: "mom", compare: { to: "previousPeriod" as const, measures: ["revenue"] } },
      ],
    };
    const line = chooseChart(monthly, { type: "line" });
    expect(line.y).toEqual(["revenue", "revenue_previous", "revenue_change_pct"]);
    // To a number: one figure, its earlier value as its change.
    const kpi = chooseChart(monthly, { ...line, type: "kpi" });
    expect(kpi.y).toEqual(["revenue"]);
    expect(Object.keys(kpi.previous ?? {})).toEqual(["revenue_previous"]);
    // And back: the earlier value is drawn beside its measure again.
    const back = chooseChart(monthly, { ...kpi, type: "line" });
    expect(back.y).toEqual(["revenue", "revenue_previous"]);
    expect(Object.keys(back.previous ?? {})).toEqual(["revenue_previous"]);
    // A number of a companion alone, when that is all that's asked, stays.
    expect(chooseChart(monthly, { type: "kpi", y: ["revenue_change_pct"] }).y).toEqual([
      "revenue_change_pct",
    ]);
  });

  it("carries layout and reference lines as the chart's look", () => {
    const chart = chooseChart(
      { measures: ["events", "users"], by: "week" },
      { layout: "overlay", referenceLines: [{ value: 100, label: "Target" }] },
    );
    expect(chart).toMatchObject({
      layout: "overlay",
      referenceLines: [{ value: 100, label: "Target" }],
      y: ["events", "users"],
    });
  });
});
