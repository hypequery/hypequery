import { describe, expect, it } from "vitest";
import { analysisDocumentSchema, type AnalysisDocument } from "@/lib/analyses/document";
import { runAnalysisTool } from "@/lib/analyses/tools";
import { dashboardToolCallbacks } from "./assistant";

/**
 * What people ask chat to change on a dashboard, each as the tool call that
 * does it, run through the tool, the operations and the save as a turn runs
 * them. A new kind of request belongs here with the call that answers it.
 */
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";

const field = (name: string, type = "string") => ({
  name,
  type,
  operators: ["eq", "in"],
  filterable: true,
  groupable: true,
});
const DEPLOYMENT = {
  datasets: [
    {
      name: "orders",
      endpoint: { path: "/orders", tenant: { kind: "none" } },
      tenant: { kind: "none" },
      timeField: "created_at",
      dimensions: [field("created_at", "timestamp"), field("region"), field("plan")],
      measures: ["revenue", "orders", "refunds"].map((name) => ({
        name,
        aggregation: "sum",
        filters: [],
      })),
      filters: [],
      relationships: [],
    },
    {
      name: "tickets",
      endpoint: { path: "/tickets", tenant: { kind: "none" } },
      tenant: { kind: "none" },
      timeField: "opened_at",
      dimensions: [field("opened_at", "timestamp"), field("region")],
      measures: [{ name: "tickets", aggregation: "count", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
} as never;

const usd = { kind: "currency" as const, currency: "USD" };
const where = (name: string, value: string) => ({
  kind: "comparison" as const,
  operator: "eq" as const,
  left: { kind: "reference" as const, name },
  right: { kind: "literal" as const, value },
});

const BOARD: AnalysisDocument = {
  version: 1,
  title: "Sales",
  filters: [],
  dateRange: { preset: "last-12-months" },
  display: { legend: "bottom", grid: "both" },
  tiles: [
    {
      id: "total",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi", y: ["revenue"], format: usd, formats: { revenue: usd } },
    },
    {
      id: "trend",
      title: "Revenue by month",
      dataset: "orders",
      query: { measures: ["revenue"], by: "month" },
      chart: {
        type: "line",
        x: "period",
        y: ["revenue"],
        format: usd,
        labels: { revenue: "Sales" },
        referenceLines: [{ field: "revenue", aggregate: "avg" }],
        display: {
          curve: "smooth",
          yAxis: { show: true, max: 5000, title: "USD" },
          colors: { Sales: "#2563eb", Other: "#94a3b8" },
        },
      },
      layout: { w: 4, h: 2 },
    },
    {
      id: "regions",
      title: "Revenue by region",
      dataset: "orders",
      query: { measures: ["revenue"], dimensions: ["region"], filters: [where("plan", "pro")] },
      chart: { type: "bar", x: "region", y: ["revenue"], display: { topN: 5 } },
    },
    {
      id: "list",
      title: "Orders",
      dataset: "orders",
      query: { measures: ["revenue", "orders"], dimensions: ["region"] },
      chart: {
        type: "table",
        table: { totals: "bottom", conditional: { revenue: { kind: "scale" } } },
      },
    },
  ],
};

function chat(document = BOARD) {
  let saved = { id: ID, title: document.title, document, revision: 1, mine: true };
  const { callbacks, drain } = dashboardToolCallbacks({
    scope: { projectId: "p" },
    userId: "u",
    readContract: async () => DEPLOYMENT,
    allCustomers: false,
    store: {
      MAX_DASHBOARDS_PER_PROJECT: 500,
      countDashboards: async () => 0,
      readDashboard: async () => saved,
      createDashboard: async (_viewer: unknown, next: AnalysisDocument) =>
        (saved = { ...saved, title: next.title, document: next, revision: 1 }),
      saveDashboard: async (_v: unknown, _id: string, next: AnalysisDocument, revision: number) =>
        (saved = { ...saved, title: next.title, document: next, revision: revision + 1 }),
    } as never,
  });
  return {
    call: (tool: string, input: unknown) => runAnalysisTool(tool, input, callbacks),
    edit: (operations: readonly object[], revision = saved.revision) =>
      runAnalysisTool("update_analysis", { analysisId: ID, revision, operations }, callbacks),
    saved: () => saved.document,
    tile: (id: string) => saved.document.tiles.find((tile) => tile.id === id),
    drain,
  };
}

type Case = {
  readonly ask: string;
  readonly ops: readonly object[];
  readonly then: (board: ReturnType<typeof chat>) => void;
};
const update = (tileId: string, change: object) => ({ op: "update_tile", tileId, ...change });

const CASES: readonly Case[] = [
  {
    ask: "make the trend a bar chart",
    ops: [update("trend", { chart: { type: "bar" } })],
    then: ({ tile }) =>
      expect(tile("trend")).toMatchObject({
        layout: { w: 4, h: 2 },
        chart: { type: "bar", display: { yAxis: { max: 5000 } } },
      }),
  },
  {
    ask: "hide the title, then show it again",
    ops: [update("total", { hideTitle: true }), update("trend", { hideTitle: false })],
    then: ({ tile }) => {
      expect(tile("total")).toMatchObject({ title: "Revenue", hideTitle: true });
      expect(tile("trend")).not.toHaveProperty("hideTitle");
    },
  },
  {
    ask: "compare revenue with last year, as a number and along time",
    ops: [
      update("total", { compare: "previous-year" }),
      update("trend", { compare: "previous-period" }),
    ],
    then: ({ tile }) => {
      expect(tile("total")!.compare).toBe("previous-year");
      expect(tile("trend")!.compare).toBe("previous-period");
    },
  },
  {
    ask: "take the limit off the y axis but keep its title",
    ops: [update("trend", { chart: { display: { yAxis: { max: null } } } })],
    then: ({ tile }) =>
      expect(tile("trend")!.chart.display!.yAxis).toEqual({ show: true, title: "USD" }),
  },
  {
    ask: "call the y axis Dollars",
    ops: [update("trend", { chart: { display: { yAxis: { title: "Dollars" } } } })],
    then: ({ tile }) =>
      expect(tile("trend")!.chart.display!.yAxis).toEqual({
        show: true,
        max: 5000,
        title: "Dollars",
      }),
  },
  {
    ask: "make the line red",
    ops: [update("trend", { chart: { display: { colors: { Sales: "#dc2626" } } } })],
    then: ({ tile }) =>
      expect(tile("trend")!.chart.display).toMatchObject({
        curve: "smooth",
        colors: { Sales: "#dc2626", Other: "#94a3b8" },
      }),
  },
  {
    ask: "go back to the normal colour and drop the average line",
    ops: [
      update("trend", { chart: { referenceLines: null, display: { colors: { Sales: null } } } }),
    ],
    then: ({ tile }) => {
      expect(tile("trend")!.chart).not.toHaveProperty("referenceLines");
      expect(tile("trend")!.chart.display!.colors).toEqual({ Other: "#94a3b8" });
    },
  },
  {
    ask: "add a target of 1000",
    ops: [update("regions", { chart: { referenceLines: [{ value: 1000, label: "Target" }] } })],
    then: ({ tile }) =>
      expect(tile("regions")!.chart.referenceLines).toEqual([{ value: 1000, label: "Target" }]),
  },
  {
    ask: "show every region, not the top 5",
    ops: [update("regions", { chart: { display: { topN: null } } })],
    then: ({ tile }) => expect(tile("regions")!.chart).not.toHaveProperty("display"),
  },
  {
    ask: "show revenue without decimals, then as the model has it",
    ops: [
      update("total", { chart: { formats: { revenue: { ...usd, decimals: 0 } } } }),
      update("trend", { chart: { formats: { revenue: null } } }),
    ],
    then: ({ tile }) => {
      expect(tile("total")!.chart.formats).toEqual({ revenue: { ...usd, decimals: 0 } });
      expect(tile("trend")!.chart).not.toHaveProperty("formats");
      expect(tile("trend")!.chart).not.toHaveProperty("format");
    },
  },
  {
    ask: "show orders instead of revenue: not in dollars, nor named Sales",
    ops: [update("trend", { title: "Orders", query: { measures: ["orders"], by: "month" } })],
    then: ({ tile }) => {
      const { chart } = tile("trend")!;
      expect(chart).toMatchObject({ type: "line", y: ["orders"], display: { curve: "smooth" } });
      for (const key of ["format", "formats", "labels", "referenceLines"])
        expect(chart).not.toHaveProperty(key);
    },
  },
  {
    ask: "by week instead",
    ops: [update("trend", { query: { measures: ["revenue"], by: "week" } })],
    then: ({ tile }) =>
      expect(tile("trend")).toMatchObject({
        query: { by: "week" },
        chart: { type: "line", labels: { revenue: "Sales" }, formats: { revenue: usd } },
      }),
  },
  {
    ask: "split it by plan, stacked to 100%",
    ops: [
      update("trend", {
        query: { measures: ["revenue"], by: "month", dimensions: ["plan"] },
        chart: { type: "area", stack: "percent", series: "plan" },
      }),
    ],
    then: ({ tile }) =>
      expect(tile("trend")!.chart).toMatchObject({ x: "period", series: "plan", stack: "percent" }),
  },
  {
    ask: "switch the regions chart to tickets",
    ops: [
      update("regions", {
        title: "Tickets by region",
        dataset: "tickets",
        query: { measures: ["tickets"], dimensions: ["region"] },
      }),
    ],
    then: ({ tile }) =>
      expect(tile("regions")).toMatchObject({
        dataset: "tickets",
        chart: { type: "bar", x: "region", y: ["tickets"] },
      }),
  },
  {
    ask: "add a wide orders chart at the top, compared with last year",
    ops: [
      {
        op: "add_tile",
        position: 0,
        tile: {
          title: "Orders by month",
          dataset: "orders",
          query: { measures: ["orders"], by: "month" },
          chart: { type: "area" },
          layout: { w: 4 },
          compare: "previous-year",
          ignoreFilters: ["region"],
        },
      },
    ],
    then: ({ saved }) =>
      expect(saved().tiles[0]).toMatchObject({
        title: "Orders by month",
        layout: { w: 4 },
        compare: "previous-year",
        ignoreFilters: ["region"],
      }),
  },
  {
    ask: "put the number last, make it half width, and remove the table",
    ops: [
      { op: "move_tile", tileId: "total", position: 99 },
      update("total", { layout: { w: 2 } }),
      { op: "remove_tile", tileId: "list" },
    ],
    then: ({ saved }) => {
      expect(saved().tiles.map((tile) => tile.id)).toEqual(["trend", "regions", "total"]);
      expect(saved().tiles[2]!.layout).toEqual({ w: 2 });
    },
  },
  {
    ask: "only show EMEA, last 30 days, and let people pick a plan",
    ops: [
      { op: "set_filters", filters: [{ filter: "region", operator: "eq", value: "EMEA" }] },
      { op: "set_date_range", dateRange: { preset: "last-30-days" } },
      { op: "pin_filters", filters: ["plan"] },
    ],
    then: ({ saved }) =>
      expect(saved()).toMatchObject({
        filters: [{ filter: "region", operator: "eq", value: "EMEA" }],
        dateRange: { preset: "last-30-days" },
        pinnedFilters: ["plan"],
      }),
  },
  {
    ask: "keep the total for all regions and all time",
    ops: [update("total", { ignoreFilters: ["region"], ignoreDateRange: true })],
    then: ({ tile }) =>
      expect(tile("total")).toMatchObject({ ignoreFilters: ["region"], ignoreDateRange: true }),
  },
  {
    ask: "the regions chart should count every plan",
    ops: [{ op: "set_tile_filters", tileId: "regions", filters: [] }],
    then: ({ tile }) => expect(tile("regions")!.query).not.toHaveProperty("filters"),
  },
  {
    ask: "dashed gridlines everywhere, and the legend back to normal",
    ops: [{ op: "set_display", display: { gridStyle: "dashed", legend: null } }],
    then: ({ saved }) => expect(saved().display).toEqual({ grid: "both", gridStyle: "dashed" }),
  },
  {
    ask: "colour the orders column too and drop the total row",
    ops: [
      update("list", {
        chart: { table: { totals: null, conditional: { orders: { kind: "scale" } } } },
      }),
    ],
    then: ({ tile }) =>
      expect(tile("list")!.chart.table).toEqual({
        conditional: { revenue: { kind: "scale" }, orders: { kind: "scale" } },
      }),
  },
  {
    ask: "make that column green up, red down instead",
    ops: [update("list", { chart: { table: { conditional: { revenue: { kind: "delta" } } } } })],
    then: ({ tile }) =>
      expect(tile("list")!.chart.table!.conditional).toEqual({ revenue: { kind: "delta" } }),
  },
];

describe("what people ask chat to change", () => {
  it.each(CASES)("$ask", async ({ ops, then }) => {
    const board = chat();
    const result = await board.edit(ops);
    expect(result.isError, result.content).toBe(false);
    expect(analysisDocumentSchema.safeParse(board.saved()).success).toBe(true);
    // The change card says something of every change.
    expect(board.drain()[0]!.summary.length).toBeGreaterThan(0);
    then(board);
  });

  it("stops comparing when asked, or when the chart can no longer draw it", async () => {
    const compared = {
      ...BOARD,
      tiles: BOARD.tiles.map((tile) =>
        tile.id === "trend" || tile.id === "total"
          ? { ...tile, compare: "previous-year" as const }
          : tile,
      ),
    };
    const board = chat(compared);
    await board.edit([
      update("total", { compare: null }),
      update("trend", { query: { measures: ["revenue"], dimensions: ["region"] } }),
    ]);
    expect(board.tile("total")).not.toHaveProperty("compare");
    expect(board.tile("trend")).not.toHaveProperty("compare");
  });

  it("creates a dashboard sized and compared in one call", async () => {
    const board = chat();
    const result = await board.call("create_analysis", {
      title: "Overview",
      tiles: [
        {
          title: "Revenue",
          dataset: "orders",
          query: { measures: ["revenue"] },
          compare: "previous-period",
          layout: { w: 1 },
          hideTitle: true,
        },
      ],
      dateRange: { preset: "last-30-days" },
    });
    expect(result.isError).toBe(false);
    expect(board.saved().tiles[0]).toMatchObject({
      compare: "previous-period",
      layout: { w: 1 },
      hideTitle: true,
    });
  });

  const REFUSED: readonly (readonly [string, readonly object[], RegExp])[] = [
    [
      "a comparison on a chart without time",
      [update("regions", { compare: "previous-year" })],
      /can't be compared.*query with `by`/,
    ],
    ["an option charts don't have", [update("trend", { chart: { colour: "red" } })], /colour/],
    [
      "a misspelt option, even to clear it",
      [update("trend", { chart: { display: { smooth: null } } })],
      /smooth/,
    ],
    [
      "a colour that isn't one",
      [update("trend", { chart: { display: { colors: { Sales: "red" } } } })],
      /#2563eb/,
    ],
    [
      "another dataset without its query",
      [update("trend", { dataset: "tickets" })],
      /needs the query/,
    ],
    ["a field nobody published", [update("trend", { query: { measures: ["margin"] } })], /margin/],
    ["a tile that isn't there", [update("gone", { title: "x" })], /no tile "gone"/],
  ];
  it.each(REFUSED)("refuses %s, saying why, and saves nothing", async (_name, ops, why) => {
    const board = chat();
    // One bad edit leaves the good one beside it unsaved too.
    const result = await board.edit([{ op: "rename", title: "New" }, ...ops]);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(why);
    expect(board.saved()).toBe(BOARD);
  });

  it("refuses a made-up field on a tile that was broken already, and still renames it", async () => {
    const broken = {
      ...BOARD,
      tiles: [
        { ...BOARD.tiles[0]!, query: { measures: ["old"] }, chart: { type: "kpi" as const } },
      ],
    };
    const board = chat(broken);
    const invented = await board.edit([update("total", { query: { measures: ["margin"] } })]);
    expect(invented.content).toMatch(/margin, which Published doesn't have/);
    expect((await board.edit([update("total", { title: "Old" })])).isError).toBe(false);
  });

  it("refuses an edit read before someone else's change, then takes it once read again", async () => {
    const board = chat();
    await board.edit([{ op: "rename", title: "First" }]);
    const stale = await board.edit([{ op: "rename", title: "Second" }], 1);
    expect(stale).toMatchObject({ isError: true });
    expect(stale.content).toMatch(/now revision 2/);
    expect((await board.edit([{ op: "rename", title: "Second" }])).isError).toBe(false);
  });
});
