import { describe, expect, it } from "vitest";
import type { AnalysisTile } from "@/lib/analyses/document";
import { chooseChart } from "@/lib/analyses/chart-rules";
import { chartWithModel } from "./chart-labels";
import type { DashboardDatasetFields } from "./field-catalog";

const usd = { kind: "currency", currency: "USD" } as const;
const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [
      { name: "revenue", label: "Revenue", format: usd },
      { name: "orders", label: "Orders" },
      { name: "margin", label: "Margin", format: { kind: "percent" } },
    ],
    dimensions: [
      { name: "sku", label: "SKU", type: "string", joined: false },
      { name: "customer.segment", label: "Segment (customer)", type: "string", joined: true },
    ],
    filters: [],
    timeField: true,
  },
];

const tile = (query: AnalysisTile["query"], chart: AnalysisTile["chart"]): AnalysisTile => ({
  id: "t",
  title: "T",
  dataset: "orders",
  query,
  chart,
});

describe("a tile's chart with the data model", () => {
  it("labels every field the tile uses and formats its measures", () => {
    const chart = chartWithModel(
      tile(
        { dimensions: ["sku", "customer.segment"], measures: ["revenue", "orders", "margin"] },
        { type: "table" },
      ),
      fields,
    );
    expect(chart).toEqual({
      type: "table",
      labels: {
        sku: "SKU",
        "customer.segment": "Segment (customer)",
        revenue: "Revenue",
        orders: "Orders",
        margin: "Margin",
      },
      formats: { revenue: usd, margin: { kind: "percent" } },
    });
  });

  it("gives a single measure its format, and a grain's periods a label", () => {
    expect(
      chartWithModel(
        tile({ measures: ["revenue"], by: "month" }, { type: "line", x: "period", y: ["revenue"] }),
        fields,
      ),
    ).toEqual({
      type: "line",
      x: "period",
      y: ["revenue"],
      format: usd,
      labels: { revenue: "Revenue", period: "Month" },
      formats: { revenue: usd },
    });
  });

  it("labels the periods of a stored minute or hour tile", () => {
    for (const [by, period] of [
      ["minute", "Minute"],
      ["hour", "Hour"],
    ] as const)
      expect(
        chartWithModel(
          tile({ measures: ["revenue"], by }, { type: "line", x: "period", y: ["revenue"] }),
          fields,
        ).labels?.period,
      ).toBe(period);
  });

  it("keeps what the chart carries over the catalog", () => {
    const pinned = tile(
      { measures: ["revenue", "margin"] },
      {
        type: "kpi",
        y: ["revenue", "margin"],
        format: { kind: "number" },
        labels: { revenue: "Net revenue" },
        formats: { margin: { kind: "number", decimals: 2 } },
      },
    );
    const chart = chartWithModel(pinned, fields);
    expect(chart.labels).toEqual({ revenue: "Net revenue", margin: "Margin" });
    expect(chart.format).toEqual({ kind: "number" });
    // The chart's format is its first measure's; the second keeps its own.
    expect(chart.formats).toEqual({ margin: { kind: "number", decimals: 2 } });
  });

  it("formats a compare's columns as its measure, and its change percent as a percent", () => {
    const chart = chartWithModel(
      tile(
        {
          dimensions: ["sku"],
          measures: ["revenue"],
          by: "month",
          transforms: [
            {
              op: "compare",
              periodField: "period",
              current: "2026-02-01",
              previous: "2026-01-01",
              measures: ["revenue"],
              groupBy: ["sku"],
            },
          ],
        },
        { type: "table" },
      ),
      fields,
    );
    expect(chart.formats).toEqual({
      revenue: usd,
      revenue_current: usd,
      revenue_previous: usd,
      revenue_change: usd,
      revenue_change_percent: { kind: "percent", decimals: 1, fraction: true },
    });
  });

  it("names and formats calculation columns from their measures, over a chart chosen without the model (AN-V1)", () => {
    const query: AnalysisTile["query"] = {
      measures: ["revenue"],
      by: "month",
      calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
    };
    // What the assistant's tile carries: chosen with no dataset shape.
    const chosen = chooseChart(query, { labels: { revenue_change: "Change" } });
    expect(chosen.labels?.revenue_previous).toBe("revenue (previous month)");
    const chart = chartWithModel(tile(query, chosen), fields);
    expect(chart.labels).toMatchObject({
      revenue_previous: "Revenue (previous month)",
      revenue_change_pct: "Revenue % change",
      // A name the chart chose itself stays.
      revenue_change: "Change",
    });
    expect(chart.formats).toMatchObject({
      revenue_previous: usd,
      revenue_change: { ...usd, signed: true },
      revenue_change_pct: { kind: "percent", decimals: 1, fraction: true, signed: true },
    });
  });

  it("reads a ratio saved before fractions were marked as a fraction, keeping its style", () => {
    const query: AnalysisTile["query"] = {
      measures: ["revenue"],
      by: "month",
      calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
    };
    const saved = (format: object) =>
      chartWithModel(
        tile(query, {
          type: "table",
          formats: { revenue_change_pct: format as { kind: "percent" } },
        }),
        fields,
      ).formats?.revenue_change_pct;
    // As chosen then: the plain ratio format, which the model's replaces.
    expect(saved({ kind: "percent", decimals: 1, signed: true })).toEqual({
      kind: "percent",
      decimals: 1,
      fraction: true,
      signed: true,
    });
    // Styled by the author: their style, still a fraction.
    expect(saved({ kind: "percent", decimals: 0 })).toEqual({
      kind: "percent",
      decimals: 0,
      fraction: true,
    });
  });

  it("leaves a chart alone without a catalog for its dataset", () => {
    const plain = tile({ measures: ["revenue"] }, { type: "kpi", y: ["revenue"] });
    expect(chartWithModel(plain, undefined)).toBe(plain.chart);
    expect(chartWithModel({ ...plain, dataset: "events" }, fields)).toBe(plain.chart);
  });
});
