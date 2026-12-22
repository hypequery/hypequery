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
    { kind: "~", text: "Tile: Revenue" },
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
