import { expect, it } from "vitest";
import type { AnalysisDocument, AnalysisTile } from "@/lib/analyses/document";
import { describeDashboardChange } from "./describe";

const tile = (id: string, title: string, measure = "revenue"): AnalysisTile => ({
  id,
  title,
  dataset: "orders",
  query: { measures: [measure] },
  chart: { type: "kpi" },
});
const doc = (tiles: AnalysisTile[], extra: Partial<AnalysisDocument> = {}): AnalysisDocument => ({
  version: 1,
  title: "Revenue",
  tiles,
  filters: [],
  ...extra,
});

it("lists every tile of a new dashboard as added", () => {
  expect(describeDashboardChange(null, doc([tile("a", "Revenue")]))).toEqual([
    { kind: "+", text: "Tile: Revenue" },
  ]);
});

it("names added, changed, renamed and removed tiles", () => {
  const before = doc([tile("a", "Revenue"), tile("b", "Orders", "orders"), tile("c", "AOV")]);
  const after = doc([tile("a", "Revenue", "net_revenue"), tile("b", "Order count", "orders")]);
  expect(describeDashboardChange(before, after)).toEqual([
    { kind: "~", text: "Tile: Revenue (data)" },
    { kind: "~", text: 'Renamed tile "Orders" to "Order count"' },
    { kind: "-", text: "Tile: AOV" },
  ]);
});

it("names reordering, the title, filters and the date range", () => {
  const before = doc([tile("a", "A"), tile("b", "B")]);
  const after = doc([tile("b", "B"), tile("a", "A")], {
    title: "Exec",
    filters: [{ filter: "region", operator: "eq", value: "EU" }],
    dateRange: { preset: "year-to-date" },
  });
  expect(describeDashboardChange(before, after).map((line) => line.text)).toEqual([
    "Reordered tiles",
    'Renamed to "Exec"',
    "Filters: region",
    "Date range: year to date",
  ]);
});

it("names a new size alone as a resize", () => {
  const before = doc([tile("a", "Revenue"), tile("b", "Orders", "orders")]);
  const after = doc([
    { ...tile("a", "Revenue"), layout: { w: 2, h: 2 } },
    { ...tile("b", "Order count", "orders"), layout: { w: 4 } },
  ]);
  expect(describeDashboardChange(before, after)).toEqual([
    { kind: "~", text: "Resized tile: Revenue" },
    { kind: "~", text: "Resized tile: Order count" },
    { kind: "~", text: 'Renamed tile "Orders" to "Order count"' },
  ]);
  expect(describeDashboardChange(after, after)).toEqual([]);
});

it("says what changed on a tile, and that a funnel or retention tile went", () => {
  const before = doc([tile("a", "Revenue")], {
    eventTiles: [{ id: "event-1", title: "Signup funnel" }] as never,
  });
  const after = doc([
    {
      ...tile("a", "Sales"),
      chart: { type: "kpi", display: { legend: "none" } },
      query: {
        measures: ["revenue"],
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "region" },
            right: { kind: "literal", value: "EU" },
          },
        ],
      },
      compare: "previous-year",
      hideTitle: true,
      ignoreDateRange: true,
    },
  ]);
  expect(describeDashboardChange(before, after).map((line) => line.text)).toEqual([
    "Tile: Sales (its own filters, look, compared with the previous year, title hidden, which dashboard filters it takes)",
    'Renamed tile "Revenue" to "Sales"',
    "Tile: Signup funnel",
  ]);
  const line = { ...tile("a", "Revenue"), chart: { type: "table" as const } };
  expect(describeDashboardChange(doc([tile("a", "Revenue")]), doc([line]))).toEqual([
    { kind: "~", text: "Tile: Revenue (chart type)" },
  ]);
});
