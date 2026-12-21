import { describe, expect, it } from "vitest";
import type { CatalogDataset } from "../protocol";
import {
  chartFor,
  chipFilters,
  comparison,
  rangeOf,
  resolveDateRange,
  timeFilterOf,
  withMeasureToggled,
  withRange,
} from "./query-edit";

const shipments: CatalogDataset = {
  name: "shipments",
  description: "",
  timeDimension: "shipped_at",
  dimensions: [
    {
      name: "carrier",
      label: "Carrier",
      type: "string",
      groupable: true,
      filterable: true,
      time: false,
    },
    { name: "region", type: "string", groupable: true, filterable: true, time: false },
    { name: "shipped_at", type: "timestamp", groupable: true, filterable: true, time: true },
  ],
  measures: [
    {
      name: "revenue",
      label: "Revenue",
      format: { kind: "currency", currency: "USD" },
      additive: true,
    },
    { name: "avg_days", additive: false },
  ],
  filters: [
    { name: "carrier", type: "string", operators: ["eq", "in"] },
    { name: "shipped", type: "timestamp", operators: ["gte", "lt", "between"] },
  ],
};

const NOW = new Date("2026-10-21T12:00:00Z");

describe("query edits", () => {
  it("tags list values and leaves scalars bare", () => {
    expect(comparison("carrier", "eq", "DHL").right.value).toBe("DHL");
    expect(comparison("carrier", "in", ["DHL", "UPS"]).right.value).toEqual({
      $hypequery: { type: "array", version: 1, values: ["DHL", "UPS"] },
    });
  });

  it("toggles a measure, dropping the having conditions on one it removes", () => {
    const query = {
      measures: ["revenue", "avg_days"],
      dimensions: ["carrier"],
      having: [
        { measure: "revenue", operator: "gt" as const, value: 100 },
        { measure: "avg_days", operator: "lt" as const, value: 3 },
      ],
    };
    expect(withMeasureToggled(query, "avg_days")).toEqual({
      measures: ["revenue"],
      dimensions: ["carrier"],
      having: [{ measure: "revenue", operator: "gt", value: 100 }],
    });
    const onlyRevenue = { measures: ["revenue", "avg_days"], having: [query.having[0]!] };
    expect(withMeasureToggled(onlyRevenue, "revenue")).toEqual({ measures: ["avg_days"] });
    expect(withMeasureToggled({ measures: ["revenue"] }, "avg_days")).toEqual({
      measures: ["revenue", "avg_days"],
    });
    // An answer always measures something.
    expect(withMeasureToggled({ measures: ["revenue"] }, "revenue")).toBeNull();
  });

  it("resolves presets as inclusive UTC dates", () => {
    expect(resolveDateRange({ preset: "last-7-days" }, NOW)).toEqual({
      from: "2026-10-15",
      to: "2026-10-21",
    });
    expect(resolveDateRange({ preset: "quarter-to-date" }, NOW)).toEqual({
      from: "2026-10-01",
      to: "2026-10-21",
    });
    expect(resolveDateRange({ preset: "last-12-months" }, NOW).from).toBe("2025-10-22");
  });

  it("sets a range through the time filter, half-open so the last day counts", () => {
    const filter = timeFilterOf(shipments)!;
    expect(filter.name).toBe("shipped");
    const query = withRange(
      { measures: ["revenue"], filters: [comparison("carrier", "eq", "DHL")] },
      filter,
      { from: "2026-01-01", to: "2026-03-31" },
    );
    expect(query.filters).toEqual([
      comparison("carrier", "eq", "DHL"),
      comparison("shipped", "gte", "2026-01-01"),
      comparison("shipped", "lt", "2026-04-01"),
    ]);
    expect(rangeOf(query, filter)).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(chipFilters(query, filter)).toEqual([comparison("carrier", "eq", "DHL")]);
    // Removing the range keeps the other filters, and drops `filters` when none are left.
    expect(withRange(query, filter, null).filters).toEqual([comparison("carrier", "eq", "DHL")]);
    expect(withRange({ measures: ["revenue"] }, filter, null)).toEqual({ measures: ["revenue"] });
  });

  it("has no range for a dataset without a date filter", () => {
    expect(timeFilterOf({ ...shipments, filters: [shipments.filters[0]!] })).toBeUndefined();
  });

  it("charts an edited query by the same rules, keeping a view that still fits", () => {
    expect(chartFor({ measures: ["revenue"], dimensions: ["carrier"] }, shipments)).toMatchObject({
      type: "bar",
      x: "carrier",
      y: ["revenue"],
      labels: { carrier: "Carrier", revenue: "Revenue" },
      format: { kind: "currency", currency: "USD" },
    });
    expect(chartFor({ measures: ["revenue"], by: "month" }, shipments, "area").type).toBe("area");
    // A KPI hint can't make a split query a number.
    expect(
      chartFor({ measures: ["revenue"], dimensions: ["carrier"] }, shipments, "kpi").type,
    ).toBe("bar");
  });
});
