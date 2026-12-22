import { describe, expect, it } from "vitest";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { applyDashboardEdit, chartAs } from "@hypequery/embed/internal/dashboard-lib/edits";

const tile = (id: string) => ({
  id,
  title: id.toUpperCase(),
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi" as const },
});
const document: AnalysisDocument = {
  version: 1,
  title: "Revenue",
  tiles: [tile("a"), tile("b"), tile("c")],
  filters: [],
  dateRange: { preset: "year-to-date" },
};
const ids = (next: AnalysisDocument) => next.tiles.map((item) => item.id);

describe("direct dashboard edits", () => {
  it("moves, removes and renames tiles", () => {
    expect(
      ids(applyDashboardEdit(document, { op: "move_tile", tileId: "c", position: 0 })),
    ).toEqual(["c", "a", "b"]);
    expect(
      ids(applyDashboardEdit(document, { op: "move_tile", tileId: "a", position: 9 })),
    ).toEqual(["b", "c", "a"]);
    expect(ids(applyDashboardEdit(document, { op: "remove_tile", tileId: "b" }))).toEqual([
      "a",
      "c",
    ]);
    const renamed = applyDashboardEdit(document, {
      op: "rename_tile",
      tileId: "b",
      title: " Orders ",
    });
    expect(renamed.tiles[1]!.title).toBe("Orders");
  });

  it("keeps a title when the new one is blank", () => {
    expect(applyDashboardEdit(document, { op: "rename", title: "  " }).title).toBe("Revenue");
  });

  it("adds a tile with an id unique in the document, at the end", () => {
    const taken: AnalysisDocument = { ...document, tiles: [tile("a"), tile("tile-4")] };
    const added = applyDashboardEdit(taken, {
      op: "add_tile",
      tile: {
        title: "Revenue by region",
        dataset: "orders",
        query: { dimensions: ["region"], measures: ["revenue"] },
        chart: { type: "bar", x: "region", y: ["revenue"] },
      },
    });
    expect(ids(added)).toEqual(["a", "tile-4", "tile-3"]);
    expect(added.tiles[2]).toMatchObject({ title: "Revenue by region", chart: { type: "bar" } });
    const again = applyDashboardEdit(added, { op: "add_tile", tile: added.tiles[2]! });
    expect(new Set(ids(again)).size).toBe(4);
  });

  it("replaces a tile's content in place, keeping its id", () => {
    const content = {
      title: "Orders by month",
      dataset: "orders",
      query: { measures: ["orders"], by: "month" as const },
      chart: { type: "line" as const, x: "period", y: ["orders"] },
    };
    const updated = applyDashboardEdit(document, { op: "update_tile", tileId: "b", tile: content });
    expect(ids(updated)).toEqual(["a", "b", "c"]);
    expect(updated.tiles[1]).toEqual({ id: "b", ...content });
    expect(document.tiles[1]!.title).toBe("B");
    expect(applyDashboardEdit(document, { op: "update_tile", tileId: "z", tile: content })).toEqual(
      document,
    );
  });

  it("keeps a tile's size when the editor replaces its content", () => {
    const sized = applyDashboardEdit(document, {
      op: "set_tile_layout",
      tileId: "b",
      layout: { w: 4, h: 2 },
    });
    expect(sized.tiles[1]!.layout).toEqual({ w: 4, h: 2 });
    const updated = applyDashboardEdit(sized, {
      op: "update_tile",
      tileId: "b",
      tile: {
        title: "B",
        dataset: "orders",
        query: { measures: ["orders"] },
        chart: { type: "kpi" },
      },
    });
    expect(updated.tiles[1]!.layout).toEqual({ w: 4, h: 2 });
  });

  it("sizes a tile, storing only what differs from the default", () => {
    const tall = applyDashboardEdit(document, {
      op: "set_tile_layout",
      tileId: "a",
      layout: { w: 2, h: 1 },
    });
    expect(tall.tiles[0]!.layout).toEqual({ w: 2 });
    const reset = applyDashboardEdit(tall, { op: "set_tile_layout", tileId: "a", layout: null });
    expect(reset.tiles[0]).not.toHaveProperty("layout");
    expect(
      applyDashboardEdit(tall, { op: "set_tile_layout", tileId: "a", layout: { h: 1 } }).tiles[0],
    ).not.toHaveProperty("layout");
  });

  it("switches a tile's chart type when the rules allow it, keeping labels and format", () => {
    const byMonth: AnalysisDocument = {
      ...document,
      tiles: [
        {
          id: "m",
          title: "Revenue by month",
          dataset: "orders",
          query: { measures: ["revenue"], by: "month" },
          chart: {
            type: "line",
            x: "period",
            y: ["revenue"],
            format: { kind: "currency", currency: "USD" },
            labels: { revenue: "Revenue" },
          },
          layout: { w: 4 },
        },
      ],
    };
    const bars = applyDashboardEdit(byMonth, { op: "set_tile_chart", tileId: "m", type: "bar" });
    expect(bars.tiles[0]).toMatchObject({
      layout: { w: 4 },
      chart: {
        type: "bar",
        x: "period",
        y: ["revenue"],
        format: { kind: "currency", currency: "USD" },
        labels: { revenue: "Revenue" },
      },
    });
    const table = applyDashboardEdit(byMonth, { op: "set_tile_chart", tileId: "m", type: "table" });
    expect(table.tiles[0]!.chart.type).toBe("table");
    // A trend can't be one number: the tile stays as it was.
    expect(applyDashboardEdit(byMonth, { op: "set_tile_chart", tileId: "m", type: "kpi" })).toEqual(
      byMonth,
    );
  });
});

describe("chart, size and filter edits", () => {
  const byRegion: AnalysisDocument = {
    ...document,
    tiles: [
      {
        id: "r",
        title: "Revenue by region",
        dataset: "orders",
        query: { measures: ["revenue"], dimensions: ["region"] },
        chart: { type: "bar", x: "region", y: ["revenue"], display: { legend: "top" } },
      },
    ],
  };

  it("merges a chart change over the tile's own look", () => {
    const next = applyDashboardEdit(byRegion, {
      op: "update_tile_chart",
      tileId: "r",
      chart: { display: { dataLabels: true }, table: { totals: "bottom" } },
    });
    expect(next.tiles[0]!.chart).toMatchObject({
      type: "bar",
      display: { legend: "top", dataLabels: true },
      table: { totals: "bottom" },
    });
  });

  it("switches type keeping the look, and refuses what the shape can't draw", () => {
    const pie = applyDashboardEdit(byRegion, { op: "set_tile_chart", tileId: "r", type: "pie" });
    expect(pie.tiles[0]!.chart).toMatchObject({
      type: "pie",
      x: "region",
      display: { legend: "top" },
    });
    const heatmap = applyDashboardEdit(byRegion, {
      op: "set_tile_chart",
      tileId: "r",
      type: "heatmap",
    });
    expect(heatmap.tiles[0]!.chart.type).toBe("bar");
  });

  it("sets a tile's own filters and which dashboard filters it ignores", () => {
    const filtered = applyDashboardEdit(byRegion, {
      op: "set_tile_filters",
      tileId: "r",
      filters: [
        {
          kind: "comparison",
          operator: "eq",
          left: { kind: "reference", name: "plan" },
          right: { kind: "literal", value: "pro" },
        },
      ],
    });
    expect(filtered.tiles[0]!.query.filters).toHaveLength(1);
    expect(
      applyDashboardEdit(filtered, { op: "set_tile_filters", tileId: "r", filters: [] }).tiles[0]!
        .query,
    ).not.toHaveProperty("filters");
    const scoped = applyDashboardEdit(byRegion, {
      op: "set_tile_scope",
      tileId: "r",
      ignoreFilters: ["region"],
      ignoreDateRange: true,
    });
    expect(scoped.tiles[0]).toMatchObject({ ignoreFilters: ["region"], ignoreDateRange: true });
    const cleared = applyDashboardEdit(scoped, {
      op: "set_tile_scope",
      tileId: "r",
      ignoreFilters: [],
      ignoreDateRange: false,
    });
    expect(cleared.tiles[0]).not.toHaveProperty("ignoreFilters");
    expect(cleared.tiles[0]).not.toHaveProperty("ignoreDateRange");
  });

  it("duplicates a tile beside itself and sets dashboard defaults", () => {
    const copied = applyDashboardEdit(document, { op: "duplicate_tile", tileId: "a" });
    expect(copied.tiles.map((item) => item.title)).toEqual(["A", "A (copy)", "B", "C"]);
    expect(new Set(copied.tiles.map((item) => item.id)).size).toBe(4);
    const styled = applyDashboardEdit(document, { op: "set_display", display: { grid: "none" } });
    expect(styled.display).toEqual({ grid: "none" });
    expect(applyDashboardEdit(styled, { op: "set_display", display: null })).not.toHaveProperty(
      "display",
    );
  });
});

describe("a tile's own height", () => {
  it("keeps a dragged height over normal or tall, and normal or tall drops it", () => {
    const sized = applyDashboardEdit(document, {
      op: "set_tile_layout",
      tileId: "a",
      layout: { w: 2, height: 140 },
    });
    expect(sized.tiles[0]!.layout).toEqual({ w: 2, height: 140 });
    const tall = applyDashboardEdit(sized, {
      op: "set_tile_layout",
      tileId: "a",
      layout: { w: 2, h: 2 },
    });
    expect(tall.tiles[0]!.layout).toEqual({ w: 2, h: 2 });
  });
});

describe("switching a compared tile's chart type", () => {
  it("shows one figure as a number and the dashed earlier period again as a line", () => {
    const query = {
      measures: ["revenue"],
      by: "month" as const,
      calculations: [
        { name: "mom", compare: { to: "previousPeriod" as const, measures: ["revenue"] } },
      ],
    };
    const line = {
      id: "t",
      title: "Revenue",
      dataset: "orders",
      query,
      chart: {
        type: "line" as const,
        x: "period",
        y: ["revenue", "revenue_previous", "revenue_change_pct"],
      },
    };
    const kpi = chartAs(line, "kpi")!;
    expect(kpi.y).toEqual(["revenue"]);
    const back = chartAs({ ...line, chart: kpi }, "line")!;
    expect(back.y).toEqual(["revenue", "revenue_previous"]);
    expect(back.previous).toHaveProperty("revenue_previous");
  });
});

describe("unpinning a filter", () => {
  it("takes it off the bar for everyone, and drops the list once empty", () => {
    const pinned = { ...document, pinnedFilters: ["unit_id", "region"] };
    expect(
      applyDashboardEdit(pinned, { op: "unpin_filter", filter: "unit_id" }).pinnedFilters,
    ).toEqual(["region"]);
    const none = applyDashboardEdit(
      { ...document, pinnedFilters: ["unit_id"] },
      { op: "unpin_filter", filter: "unit_id" },
    );
    expect("pinnedFilters" in none).toBe(false);
  });
});
