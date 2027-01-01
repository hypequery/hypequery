import { describe, expect, it } from "vitest";
import type { AnalysisDocument } from "./document";
import { applyAnalysisOperations, newAnalysis } from "./operations";

const base: AnalysisDocument = {
  version: 1,
  title: "Carriers",
  tiles: [
    {
      id: "a",
      title: "Shipments",
      dataset: "shipments",
      query: { measures: ["shipments"] },
      chart: { type: "kpi", y: ["shipments"] },
    },
    {
      id: "b",
      title: "By carrier",
      dataset: "shipments",
      query: { measures: ["shipments"], dimensions: ["carrier"] },
      chart: { type: "bar", x: "carrier", y: ["shipments"] },
    },
  ],
  filters: [],
};

describe("analysis operations", () => {
  it("draws a tile chat adds as the tile editor would, unless it names its values", () => {
    const calculations = [
      { name: "running", window: { measure: "shipments", cumulative: true } },
      { name: "vs_previous", compare: { to: "previousPeriod", measures: ["late"] } },
    ] as const;
    const result = applyAnalysisOperations(base, [
      {
        op: "add_tile",
        tile: {
          title: "Running",
          dataset: "shipments",
          query: { measures: ["shipments", "late"], by: "month", calculations: [...calculations] },
          chart: { type: "line" },
        },
      },
      {
        op: "add_tile",
        tile: {
          title: "Both",
          dataset: "shipments",
          query: { measures: ["shipments"], by: "month", calculations: [calculations[0]] },
          chart: { type: "line", y: ["shipments", "running"] },
        },
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [running, both] = result.document.tiles.slice(-2);
    // The running total in Shipments' place; Late with only its earlier value beside it.
    expect(running!.chart.y).toEqual(["running", "late", "late_previous"]);
    expect(both!.chart.y).toEqual(["shipments", "running"]);
  });

  it("refuses a per-group value or a total per group on a tile: they're dataset measures (decision 0032)", () => {
    const nested = {
      name: "per_carrier",
      nested: { measure: "shipments", grain: ["carrier"], then: "avg" as const },
    };
    const added = applyAnalysisOperations(base, [
      {
        op: "add_tile",
        tile: {
          title: "Per carrier",
          dataset: "shipments",
          query: { measures: ["shipments"], calculations: [nested] },
        },
      },
    ]);
    expect(added.ok).toBe(false);
    const changed = applyAnalysisOperations(base, [
      {
        op: "update_tile",
        tileId: "b",
        query: {
          measures: ["shipments"],
          dimensions: ["carrier"],
          calculations: [{ name: "all", total: { measure: "shipments" } }],
        },
      },
    ]);
    expect(changed.ok).toBe(false);
    expect(!changed.ok && changed.message).toMatch(/measures in the data model/);
  });

  it("has a tile ignore every dashboard filter, and take them again", () => {
    const off = applyAnalysisOperations(base, [
      { op: "update_tile", tileId: "a", ignoreDashboardFilters: true },
    ]);
    expect(off.ok && off.document.tiles[0]!.ignoreDashboardFilters).toBe(true);
    if (!off.ok) return;
    const on = applyAnalysisOperations(off.document, [
      { op: "update_tile", tileId: "a", ignoreDashboardFilters: false },
    ]);
    expect(on.ok && on.document.tiles[0]).not.toHaveProperty("ignoreDashboardFilters");
  });

  it("creates tiles with minted ids and rule-chosen charts", () => {
    const created = newAnalysis("Overview", [
      {
        title: "Trend",
        dataset: "shipments",
        query: { measures: ["shipments"], by: "week" },
        chart: { type: "kpi" },
      },
    ]);
    expect(created.success).toBe(true);
    const tile = created.data!.tiles[0]!;
    expect(tile.id).toMatch(/^t_/);
    // A KPI can't show a trend; the rule wins.
    expect(tile.chart.type).toBe("line");
  });

  it("applies edits in order", () => {
    const result = applyAnalysisOperations(base, [
      {
        op: "add_tile",
        tile: { title: "Late", dataset: "shipments", query: { measures: ["late"] } },
        position: 0,
      },
      {
        op: "update_tile",
        tileId: "b",
        query: { measures: ["shipments"], dimensions: ["carrier"], by: "month" },
      },
      { op: "move_tile", tileId: "a", position: 0 },
      { op: "rename", title: "Carrier overview" },
      { op: "set_filters", filters: [{ filter: "region", operator: "eq", value: "EMEA" }] },
      { op: "set_date_range", dateRange: { preset: "last-90-days" } },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.title).toBe("Carrier overview");
    expect(result.document.tiles.map((tile) => tile.title)).toEqual([
      "Shipments",
      "Late",
      "By carrier",
    ]);
    // The tile keeps its chart type when it still fits the new query (bars over time).
    expect(result.document.tiles[2]!.chart).toMatchObject({
      type: "bar",
      x: "period",
      series: "carrier",
    });
    expect(result.document.dateRange).toEqual({ preset: "last-90-days" });
    const cleared = applyAnalysisOperations(result.document, [
      { op: "set_date_range", dateRange: null },
    ]);
    expect(cleared.ok && cleared.document.dateRange).toBeUndefined();
    // Filters ready to pick: set once each, and an empty list removes them.
    const pinned = applyAnalysisOperations(result.document, [
      { op: "pin_filters", filters: ["region", "region", "carrier"] },
    ]);
    expect(pinned.ok && pinned.document.pinnedFilters).toEqual(["region", "carrier"]);
    if (!pinned.ok) return;
    const unpinned = applyAnalysisOperations(pinned.document, [{ op: "pin_filters", filters: [] }]);
    expect(unpinned.ok && unpinned.document).not.toHaveProperty("pinnedFilters");
    // A related dataset's field (`project.name`) pins and filters like a local one.
    const joined = applyAnalysisOperations(result.document, [
      { op: "pin_filters", filters: ["customer.segment"] },
      {
        op: "set_filters",
        filters: [{ filter: "customer.segment", operator: "eq", value: "SMB" }],
      },
    ]);
    expect(joined.ok && joined.document.pinnedFilters).toEqual(["customer.segment"]);
    expect(joined.ok && joined.document.filters).toEqual([
      { filter: "customer.segment", operator: "eq", value: "SMB" },
    ]);
  });

  it("sets an any-of group as one dashboard filter", () => {
    const group = {
      any: [
        { filter: "plan", operator: "eq" as const, value: "Pro" },
        { filter: "country", operator: "eq" as const, value: "US" },
      ],
    };
    const result = applyAnalysisOperations(base, [{ op: "set_filters", filters: [group] }]);
    expect(result.ok && result.document.filters).toEqual([group]);
    // A group holds conditions, not further groups.
    expect(
      applyAnalysisOperations(base, [{ op: "set_filters", filters: [{ any: [group] }] } as never])
        .ok,
    ).toBe(false);
  });

  it("refuses edits to tiles that aren't there, and invalid results", () => {
    expect(applyAnalysisOperations(base, [{ op: "remove_tile", tileId: "zzz" }])).toEqual({
      ok: false,
      message: 'Edit 1: no tile "zzz" in this analysis.',
    });
    const tooMany = Array.from({ length: 30 }, () => ({
      op: "add_tile" as const,
      tile: { title: "x", dataset: "shipments", query: { measures: ["x"] } },
    }));
    expect(applyAnalysisOperations(base, tooMany).ok).toBe(false);
  });

  it("keeps a tile's chart type, format and comparison when an edit leaves them alone", () => {
    const yoy = { name: "yoy", compare: { to: "previousYear" as const, measures: ["shipments"] } };
    const area: AnalysisDocument = {
      ...base,
      tiles: [
        {
          id: "t",
          title: "Trend",
          dataset: "shipments",
          query: { measures: ["shipments"], by: "month", calculations: [yoy] },
          chart: { type: "area", compare: "previous-year", format: { kind: "number" } },
        },
      ],
    };
    const formatted = applyAnalysisOperations(area, [
      { op: "update_tile", tileId: "t", chart: { format: { kind: "percent" } } },
    ]);
    expect(formatted.ok && formatted.document.tiles[0]!.chart).toMatchObject({
      type: "area",
      compare: "previous-year",
      formats: { shipments: { kind: "percent" } },
    });
    const requeried = applyAnalysisOperations(area, [
      {
        op: "update_tile",
        tileId: "t",
        query: { measures: ["shipments"], by: "week", calculations: [yoy] },
      },
    ]);
    expect(requeried.ok && requeried.document.tiles[0]!.chart).toMatchObject({
      type: "area",
      compare: "previous-year",
      y: ["shipments", "shipments_previous"],
    });
    // Without its calculation a comparison would draw nothing: it goes.
    const plain = applyAnalysisOperations(area, [
      { op: "update_tile", tileId: "t", query: { measures: ["shipments"], by: "week" } },
    ]);
    expect(plain.ok && plain.document.tiles[0]!.chart).not.toHaveProperty("compare");
  });

  it("sizes a tile, keeping its size through later edits", () => {
    const wide = applyAnalysisOperations(base, [
      { op: "update_tile", tileId: "b", layout: { w: 4 } },
    ]);
    expect(wide.ok && wide.document.tiles[1]!.layout).toEqual({ w: 4 });
    if (!wide.ok) return;
    const tall = applyAnalysisOperations(wide.document, [
      { op: "update_tile", tileId: "b", layout: { h: 2 } },
      { op: "update_tile", tileId: "b", title: "Carriers", chart: { type: "table" } },
    ]);
    expect(tall.ok && tall.document.tiles[1]).toMatchObject({
      title: "Carriers",
      layout: { w: 4, h: 2 },
      chart: { type: "table" },
    });
    expect(
      applyAnalysisOperations(base, [{ op: "update_tile", tileId: "b", layout: { w: 5 } as never }])
        .ok,
    ).toBe(false);
  });

  it("sizes a tile resized by hand again from `h`, as the dashboard's own resize does", () => {
    const resized: AnalysisDocument = {
      ...base,
      tiles: [base.tiles[0]!, { ...base.tiles[1]!, layout: { w: 2, height: 320 } }],
    };
    const tall = applyAnalysisOperations(resized, [
      { op: "update_tile", tileId: "b", layout: { h: 2 } },
    ]);
    // The dragged height would otherwise hold over the new `h`.
    expect(tall.ok && tall.document.tiles[1]!.layout).toEqual({ w: 2, h: 2 });
    const normal = applyAnalysisOperations(resized, [
      { op: "update_tile", tileId: "b", layout: { w: 4, h: 1 } },
    ]);
    // A normal height isn't stored.
    expect(normal.ok && normal.document.tiles[1]!.layout).toEqual({ w: 4 });
  });

  it("clears the display defaults when set to an empty display", () => {
    const shown: AnalysisDocument = { ...base, display: { legend: "none" } };
    const cleared = applyAnalysisOperations(shown, [{ op: "set_display", display: {} }]);
    expect(cleared.ok && cleared.document).not.toHaveProperty("display");
  });

  it("renames, resizes and removes a funnel or retention tile, and says what it can't do", () => {
    const step = (value: string) => ({
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "event" },
      right: { kind: "literal", value },
    });
    const withFunnel = {
      ...base,
      eventTiles: [
        {
          id: "event-1",
          title: "Signup funnel",
          dataset: "events",
          operation: {
            kind: "funnel",
            window: "7 day",
            filters: [step("visit")],
            steps: [
              { name: "visit", where: [step("visit")] },
              { name: "signup", where: [step("signup")] },
            ],
          },
        },
      ],
    } as unknown as AnalysisDocument;
    const edited = applyAnalysisOperations(withFunnel, [
      { op: "update_tile", tileId: "event-1", title: "Funnel", hideTitle: true, layout: { w: 4 } },
    ]);
    expect(edited.ok && edited.document.eventTiles![0]).toMatchObject({
      title: "Funnel",
      hideTitle: true,
      layout: { w: 4 },
    });
    const removed = applyAnalysisOperations(withFunnel, [{ op: "remove_tile", tileId: "event-1" }]);
    expect(removed.ok && removed.document).not.toHaveProperty("eventTiles");
    for (const operation of [
      { op: "move_tile", tileId: "event-1", position: 0 },
      { op: "update_tile", tileId: "event-1", chart: { type: "bar" } },
    ] as const) {
      const outcome = applyAnalysisOperations(withFunnel, [operation]);
      expect(!outcome.ok && outcome.message).toMatch(/"event-1" is a funnel or retention tile/);
    }
  });
});

describe("chart filters from the assistant", () => {
  it("replaces one chart's own filters and keeps the rest of its query", () => {
    const document = {
      version: 1 as const,
      title: "Revenue",
      filters: [],
      tiles: [
        {
          id: "t1",
          title: "Revenue by region",
          dataset: "orders",
          query: { measures: ["revenue"], dimensions: ["region"], limit: 10 },
          chart: { type: "bar" as const, x: "region", y: ["revenue"] },
        },
      ],
    };
    const emea = {
      kind: "comparison" as const,
      operator: "eq" as const,
      left: { kind: "reference" as const, name: "plan" },
      right: { kind: "literal" as const, value: "enterprise" },
    };
    const set = applyAnalysisOperations(document, [
      { op: "set_tile_filters", tileId: "t1", filters: [emea] },
    ]);
    expect(set.ok && set.document.tiles[0]!.query).toEqual({
      measures: ["revenue"],
      dimensions: ["region"],
      limit: 10,
      filters: [emea],
    });
    const cleared = set.ok
      ? applyAnalysisOperations(set.document, [
          { op: "set_tile_filters", tileId: "t1", filters: [] },
        ])
      : set;
    expect(cleared.ok && cleared.document.tiles[0]!.query).not.toHaveProperty("filters");
    expect(
      applyAnalysisOperations(document, [{ op: "set_tile_filters", tileId: "nope", filters: [] }])
        .ok,
    ).toBe(false);
  });
});
