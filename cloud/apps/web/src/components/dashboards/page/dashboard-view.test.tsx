// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnalysisDocument } from "@/lib/analyses/document";
import type { DashboardJson } from "@/lib/dashboards/client";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import { tileQuery, type DashboardDatasetFilters } from "@/lib/dashboards/tile-query";
import { DashboardView } from "./dashboard-view";
import { forgetTileResults } from "@hypequery/embed/internal/dashboard";

const ID = "7d0f5a52-8a43-4a43-9a3e-2b1f0a3c9d11";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push }),
}));

beforeEach(() => window.history.replaceState(null, "", `/dashboards/${ID}`));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  forgetTileResults();
});

const document: AnalysisDocument = {
  version: 1,
  title: "Revenue overview",
  tiles: [
    {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi", y: ["revenue"], format: { kind: "currency", currency: "USD" } },
    },
    {
      id: "t2",
      title: "Orders by region",
      dataset: "orders",
      query: { dimensions: ["region"], measures: ["orders"] },
      chart: { type: "table" },
    },
    {
      id: "t3",
      title: "Margin by warehouse",
      dataset: "orders",
      query: { dimensions: ["warehouse"], measures: ["margin"] },
      chart: { type: "table" },
    },
  ],
  filters: [{ filter: "region", operator: "neq", value: "APAC" }],
};

const dashboard = (overrides: Partial<DashboardJson> = {}): DashboardJson => ({
  id: ID,
  title: document.title,
  document,
  revision: 4,
  mine: true,
  shared: false,
  sharedAt: null,
  createdBy: { id: "u1", name: "Luke" },
  updatedBy: { id: "u1", name: "Luke" },
  createdAt: "2026-10-27T09:00:00.000Z",
  updatedAt: "2026-10-27T09:00:00.000Z",
  brokenTiles: [{ tileId: "t3", reason: "fields-missing", missing: ["margin", "warehouse"] }],
  brokenFilters: [],
  ...overrides,
});

const catalog: DashboardDatasetFilters[] = [
  {
    dataset: "orders",
    dateFilter: "createdAt",
    countMeasure: "orders",
    filters: [
      {
        name: "region",
        label: "Region",
        operators: ["eq", "neq", "in"],
        type: "string",
        field: "region",
      },
      {
        name: "createdAt",
        label: "Created",
        operators: ["gte", "lt"],
        type: "timestamp",
        field: "createdAt",
      },
    ],
  },
];

const saved = (body: Record<string, unknown>) =>
  Response.json({
    dashboard: dashboard({ document: body.document as AnalysisDocument, revision: 5 }),
  });

const rowsFor = (query: Record<string, unknown>) =>
  (query.measures as string[] | undefined)?.[0] === "revenue"
    ? [{ revenue: 19800000 }]
    : [
        { region: "EMEA", orders: 2140 },
        { region: "AMER", orders: 1875 },
      ];

/**
 * Answers queries with rows per first measure, saves with `save`, reads with
 * `read`. A tile's query is composed as the server does: its saved
 * query with the view the page sent, recorded in `queries`.
 */
function api(save = saved, read: () => DashboardJson = () => dashboard()) {
  const queries: { dataset: string; query: Record<string, unknown> }[] = [];
  const saves: Record<string, unknown>[] = [];
  const tileRun = new RegExp(`^/api/dashboards/${ID}/tiles/([^/]+)/query$`);
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url === "/api/assistant/event-answers" || /\/event-tiles\/[^/]+\/query$/.test(url))
      return Response.json({
        rows: [
          {
            step: "signup",
            step_index: 1,
            entities: 10,
            conversion_from_previous: 1,
            conversion_from_first: 1,
            dropoff: 0,
          },
          {
            step: "query_run",
            step_index: 2,
            entities: 4,
            conversion_from_previous: 0.4,
            conversion_from_first: 0.4,
            dropoff: 6,
          },
        ],
      });
    if (url === "/api/assistant/answers" && body?.query?.dimensions?.[0] === "eventName") {
      queries.push(body);
      return Response.json({ rows: [{ eventName: "signup" }, { eventName: "query_run" }] });
    }
    if (url === "/api/assistant/answers") {
      queries.push(body);
      return Response.json({ rows: rowsFor(body.query) });
    }
    const tileId = tileRun.exec(url)?.[1];
    if (tileId) {
      const latest = (saves.at(-1)?.document as AnalysisDocument | undefined) ?? read().document;
      const tile = latest.tiles.find((item) => item.id === tileId);
      if (!tile) return Response.json({ error: "Dashboard not found." }, { status: 404 });
      const { query } = tileQuery(tile, body.view, catalog[0], new Date());
      queries.push({ dataset: tile.dataset, query: query as Record<string, unknown> });
      return Response.json({
        rows: rowsFor(query as Record<string, unknown>),
        notes: [],
        ...(tile.chart.type === "table" ? { page: { offset: 0, limit: 10, hasMore: false } } : {}),
      });
    }
    if (url === `/api/dashboards/${ID}/share`)
      return Response.json({
        dashboard: dashboard({ shared: init?.method === "POST", sharedAt: null }),
      });
    if (url === `/api/dashboards/${ID}/duplicate` && init?.method === "POST")
      return Response.json({ dashboard: dashboard({ id: "copy-1" }) }, { status: 201 });
    if (url === `/api/dashboards/${ID}` && init?.method === "PUT") {
      saves.push(body);
      return save(body);
    }
    if (url === `/api/dashboards/${ID}`) return Response.json({ dashboard: read() });
    return Response.json({ error: "Unexpected" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { queries, saves };
}

const view = (initial = dashboard(), canEdit = true) =>
  render(<DashboardView initial={initial} catalog={catalog} canEdit={canEdit} />);

const regionFilter = (operator: string, value: unknown) => ({
  kind: "comparison",
  operator,
  left: { kind: "reference", name: "region" },
  right: { kind: "literal", value },
});

describe("the dashboard page", () => {
  it("draws every tile from the rows its query returned, with the shared filters applied", async () => {
    const { queries } = api();
    view();
    expect(await screen.findByText("$19,800,000.00")).toBeTruthy();
    expect(await screen.findByText("EMEA")).toBeTruthy();
    expect(screen.getByText("2,140")).toBeTruthy();
    expect(queries).toHaveLength(2);
    expect(queries[0]!.query.filters).toEqual([
      {
        kind: "comparison",
        operator: "neq",
        left: { kind: "reference", name: "region" },
        right: { kind: "literal", value: "APAC" },
      },
    ]);
  });

  it("reads a newer revision the host reports in place, without remounting", async () => {
    const renamed = { ...document, title: "Renamed by the chat" };
    api(saved, () => dashboard({ title: renamed.title, document: renamed, revision: 9 }));
    const { rerender } = render(
      <DashboardView initial={dashboard()} catalog={catalog} canEdit revision={4} />,
    );
    expect(await screen.findByText("EMEA")).toBeTruthy();
    rerender(<DashboardView initial={dashboard()} catalog={catalog} canEdit revision={9} />);
    expect(await screen.findByText("Renamed by the chat")).toBeTruthy();
  });

  it("reads tiles with the data model's labels and formats, and KPIs compact", async () => {
    api();
    const fields: DashboardDatasetFields[] = [
      {
        dataset: "orders",
        label: "orders",
        measures: [
          {
            name: "revenue",
            label: "Revenue",
            format: { kind: "currency", currency: "USD" },
          },
          { name: "orders", label: "Order count" },
        ],
        dimensions: [{ name: "region", label: "Sales region", type: "string", joined: false }],
        filters: ["region"],
        timeField: true,
      },
    ];
    render(<DashboardView initial={dashboard()} catalog={catalog} canEdit fields={fields} />);
    const table = await screen.findByRole("table", { name: "Orders by region" });
    expect(within(table).getByText("Sales region")).toBeTruthy();
    expect(within(table).getByText("Order count")).toBeTruthy();
    const kpi = screen.getByRole("region", { name: "Revenue" });
    expect(await within(kpi).findByText("$19.8M")).toBeTruthy();
    expect(within(kpi).queryByText("orders")).toBeNull();
  });

  it("switches a tile's chart and saves it", async () => {
    const user = userEvent.setup();
    const { saves } = api();
    view();
    await screen.findByText("EMEA");
    const tile = screen.getByRole("region", { name: "Orders by region" });
    await user.click(within(tile).getByRole("button", { name: "Chart: Table" }));
    await user.click(await screen.findByRole("option", { name: "Bar" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect((saves[0]!.document as AnalysisDocument).tiles[1]!.chart).toEqual({
      type: "bar",
      x: "region",
      y: ["orders"],
    });
  });

  it("shows a dragged tile where it would land, and saves the move dropped anywhere on the grid", async () => {
    const { saves } = api();
    view();
    await screen.findByText("EMEA");
    const titles = () =>
      screen
        .getAllByRole("region")
        .map((region) => region.getAttribute("aria-label"))
        .filter((name) => document.tiles.some((tile) => tile.title === name));
    const transfer = { effectAllowed: "", setData: () => undefined, setDragImage: () => undefined };
    fireEvent.dragStart(screen.getByRole("button", { name: "Drag Revenue to reorder" }), {
      dataTransfer: transfer,
    });
    // Past the middle of the next tile (jsdom's boxes are empty, so every point is past it).
    fireEvent.dragOver(screen.getByRole("region", { name: "Orders by region" }), {
      dataTransfer: transfer,
    });
    expect(titles()).toEqual(["Orders by region", "Revenue", "Margin by warehouse"]);
    // Dropped in a gap between tiles: the grid takes it.
    const grid = window.document.querySelector("[data-slot=dashboard-grid]")!;
    fireEvent.drop(grid, { dataTransfer: transfer });
    await waitFor(() => expect(saves).toHaveLength(1));
    expect((saves[0]!.document as AnalysisDocument).tiles.map((tile) => tile.id)).toEqual([
      "t2",
      "t1",
      "t3",
    ]);
  });

  it("names a broken tile's missing fields and never runs its query", async () => {
    const { queries } = api();
    view();
    const tile = screen.getByRole("region", { name: "Margin by warehouse" });
    expect(within(tile).getByText("margin")).toBeTruthy();
    expect(within(tile).getByText("warehouse")).toBeTruthy();
    expect(within(tile).getByText(/^Published no longer has/)).toBeTruthy();
    await screen.findByText("EMEA");
    expect(queries.some((entry) => (entry.query.measures as string[]).includes("margin"))).toBe(
      false,
    );
  });

  it("removes a tile by saving against the revision it was made on", async () => {
    const user = userEvent.setup();
    const { saves } = api();
    view();
    await user.click(screen.getByRole("button", { name: "Options for Orders by region" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]!.expectedRevision).toBe(4);
    expect((saves[0]!.document as AnalysisDocument).tiles.map((tile) => tile.id)).toEqual([
      "t1",
      "t3",
    ]);
    expect(screen.queryByRole("region", { name: "Orders by region" })).toBeNull();
  });

  it("changes only this viewer's view when a filter changes, in the URL, never saving", async () => {
    const user = userEvent.setup();
    const { queries, saves } = api();
    view();
    await screen.findByText("EMEA");
    await user.click(screen.getByRole("button", { name: "Remove Region filter" }));
    await waitFor(() => expect(queries.length).toBeGreaterThan(2));
    expect(queries.at(-1)!.query.filters).toBeUndefined();
    expect(window.location.search).toBe("?d=all");

    // Picking a value: the value list runs through the tiles' query path, with counts.
    await user.keyboard("f");
    await user.click(await screen.findByRole("option", { name: "Region" }));
    await user.click(await screen.findByRole("option", { name: /AMER/ }));
    const list = queries.find(
      (entry) => entry.query.dimensions?.toString() === "region" && entry.query.limit === 100,
    );
    expect(list?.query).toMatchObject({
      measures: ["orders"],
      orderBy: [{ field: "orders", direction: "desc" }],
    });
    expect(new URLSearchParams(window.location.search).get("f.region")).toBe('eq:"AMER"');
    await waitFor(() =>
      expect(queries.at(-1)!.query.filters).toEqual([regionFilter("eq", "AMER")]),
    );
    expect(saves).toHaveLength(0);
  });

  it("opens the view a copied link describes", async () => {
    window.history.replaceState(null, "", `/dashboards/${ID}?f.region=in%3A%5B%22EMEA%22%5D&d=all`);
    const { queries } = api();
    view();
    await screen.findByText("EMEA");
    expect(queries[0]!.query.filters).toEqual([
      regionFilter("in", { $hypequery: { type: "array", version: 1, values: ["EMEA"] } }),
    ]);
    expect(screen.getByRole("button", { name: "Region filter: condition is any of" })).toBeTruthy();
  });

  it("saves the current view as the default for members who can edit", async () => {
    const user = userEvent.setup();
    const { saves } = api();
    window.history.replaceState(null, "", `/dashboards/${ID}?f.region=eq%3A%22AMER%22&d=today`);
    view();
    await user.click(screen.getByRole("button", { name: "Save as default view" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({
      expectedRevision: 4,
      document: {
        filters: [{ filter: "region", operator: "eq", value: "AMER" }],
        dateRange: { preset: "today" },
      },
    });
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.queryByRole("button", { name: "Save as default view" })).toBeNull();
    expect(screen.getByRole("button", { name: "Region filter: value AMER" })).toBeTruthy();
  });

  it("lets viewers who can't edit filter their own view, but not save it", async () => {
    const user = userEvent.setup();
    const { saves } = api();
    view(dashboard(), false);
    await user.click(screen.getByRole("button", { name: "Remove Region filter" }));
    expect(window.location.search).toBe("?d=all");
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save as default view" })).toBeNull();
    expect(saves).toHaveLength(0);
  });

  it("refuses a stale save and reloads the dashboard someone else saved", async () => {
    const user = userEvent.setup();
    const theirs = dashboard({
      revision: 7,
      title: "Renamed by Ana",
      document: { ...document, title: "Renamed by Ana" },
    });
    api(
      () =>
        Response.json(
          { error: "Someone changed this dashboard.", dashboard: theirs },
          { status: 409 },
        ),
      () => theirs,
    );
    view();
    await user.click(screen.getByRole("button", { name: "Remove Region filter" }));
    await user.click(screen.getByRole("button", { name: "Save as default view" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Someone changed this dashboard");
    // Not saved, and the save stays off until reloaded.
    expect(
      (screen.getByRole("button", { name: "Save as default view" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(await screen.findByRole("button", { name: "Renamed by Ana, rename" })).toBeTruthy();
    expect(screen.queryByText(/Someone changed this dashboard/)).toBeNull();
  });

  it("explains how to add tiles when the dashboard is empty", () => {
    api();
    view(dashboard({ document: { ...document, tiles: [] }, brokenTiles: [] }));
    expect(screen.getByText("No tiles yet")).toBeTruthy();
    // Beside the chat (the pane) there is no link: the chat is already there.
    expect(screen.queryByRole("link", { name: "Open chat" })).toBeNull();
  });

  it("shares the owner's dashboard with the project from its actions menu, and stops sharing it", async () => {
    const user = userEvent.setup();
    api();
    view();
    const menu = () => user.click(screen.getByRole("button", { name: "Dashboard actions" }));
    await menu();
    const share = await screen.findByRole("menuitemcheckbox", { name: /Share with the project/ });
    expect(share.getAttribute("aria-checked")).toBe("false");
    await user.click(share);
    await waitFor(() =>
      expect(
        screen
          .getByRole("menuitemcheckbox", { name: /Share with the project/ })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await user.click(screen.getByRole("menuitemcheckbox", { name: /Share with the project/ }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("menuitemcheckbox", { name: /Share with the project/ })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });
  it("shows a dashboard someone else shared read-only, with who shared it and Duplicate", async () => {
    const user = userEvent.setup();
    const { saves } = api();
    push.mockReset();
    const sam = { id: "u2", name: "Sam Kim" };
    window.history.replaceState(null, "", `/dashboards/${ID}?f.region=eq%3A%22AMER%22`);
    view(dashboard({ mine: false, shared: true, createdBy: sam, updatedBy: sam }));
    expect(screen.getByText("Shared by Sam Kim")).toBeTruthy();
    // No rename, sharing, tile editing or default view.
    expect(screen.getByRole("heading", { name: "Revenue overview" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /rename/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add tile/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Options for/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as default view" })).toBeNull();
    // Tiles still run, as the viewer.
    expect(await screen.findByText("EMEA")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Dashboard actions" }));
    expect(screen.queryByRole("menuitemcheckbox", { name: /Share/ })).toBeNull();
    await user.click(await screen.findByRole("menuitem", { name: /Duplicate as my own/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboards/copy-1"));
    expect(saves).toHaveLength(0);
  });

  it("says an empty shared dashboard has no tiles, without offering to add any", () => {
    api();
    view(
      dashboard({
        mine: false,
        shared: true,
        document: { ...document, tiles: [] },
        brokenTiles: [],
      }),
    );
    expect(screen.getByText("Its owner hasn't added any tiles.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open chat" })).toBeNull();
  });

  it("opens Add tile on the tile editor's own page, with the view and the way back", async () => {
    api();
    window.history.replaceState(null, "", `/dashboards/${ID}?f.region=EMEA`);
    push.mockClear();
    const fields: DashboardDatasetFields[] = [
      {
        dataset: "orders",
        label: "orders",
        measures: [{ name: "revenue", label: "Revenue" }],
        dimensions: [],
        filters: [],
        timeField: false,
      },
    ];
    render(<DashboardView initial={dashboard()} catalog={catalog} canEdit fields={fields} />);
    fireEvent.click(screen.getAllByRole("button", { name: /Add tile/ })[0]!);
    expect(push).toHaveBeenCalledWith(
      `/dashboards/${ID}/tiles/new?view=f.region%3DEMEA&back=${encodeURIComponent(`/dashboards/${ID}?f.region=EMEA`)}`,
    );
    // The dialog doesn't open here any more.
    expect(screen.queryByRole("dialog", { name: "Add tile" })).toBeNull();
  });

  it("offers Add tile to members who can edit, and not to viewers", () => {
    api();
    view(dashboard({ document: { ...document, tiles: [] }, brokenTiles: [] }));
    // In the header and in the empty state.
    expect(screen.getAllByRole("button", { name: /Add tile/ })).toHaveLength(2);
    cleanup();
    view(dashboard(), false);
    expect(screen.queryByRole("button", { name: /Add tile/ })).toBeNull();
  });
});

describe("the dashboard's filter menu", () => {
  const customers: DashboardDatasetFilters = {
    dataset: "customers",
    dateFilter: null,
    countMeasure: null,
    filters: [
      { name: "region", label: "Region", operators: ["eq"], type: "string", field: "region" },
      {
        name: "signupAt",
        label: "Signed up",
        operators: ["gte", "lt"],
        type: "timestamp",
        field: null,
      },
      // No condition it can be set with.
      { name: "tier", label: "Tier", operators: [], type: "string", field: "tier" },
    ],
  };
  const both: AnalysisDocument = {
    ...document,
    filters: [],
    tiles: [
      document.tiles[0]!,
      {
        id: "t4",
        title: "Customers",
        dataset: "customers",
        query: { measures: ["customers"] },
        chart: { type: "kpi", y: ["customers"] },
      },
    ],
  };

  it("lists a filter under every dataset that has it, and every timestamp but the date", async () => {
    const user = userEvent.setup();
    api();
    const fields: DashboardDatasetFields[] = [
      {
        dataset: "customers",
        label: "Customers",
        measures: [],
        dimensions: [],
        filters: [],
        timeField: false,
      },
    ];
    render(
      <DashboardView
        initial={dashboard({ document: both, brokenTiles: [] })}
        catalog={[...catalog, customers]}
        canEdit
        fields={fields}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    const listed = (group: string) =>
      within(screen.getByRole("group", { name: group }))
        .getAllByRole("option")
        .map((option) => option.textContent);
    // The orders dataset's own time is the date range, not a filter of its own.
    expect(listed("orders")).toEqual(["Region"]);
    // Region again, under the dataset's label; a timestamp that isn't its date; no Tier.
    expect(listed("Customers")).toEqual(["Region", "Signed up"]);
  });
});

describe("a tile's notes", () => {
  it("say which dashboard filters a tile turns off", async () => {
    api();
    const ignoring: AnalysisDocument = {
      ...document,
      tiles: [{ ...document.tiles[0]!, ignoreFilters: ["region"] }],
    };
    view(dashboard({ document: ignoring, brokenTiles: [] }));
    const tile = screen.getByRole("region", { name: "Revenue" });
    expect(within(tile).getByText("Region turned off for this chart")).toBeTruthy();
  });
});

describe("the dashboard's header", () => {
  it("holds when it last ran and Refresh beside the actions, not the filter row", () => {
    api();
    view();
    // The page's header comes first; each tile has its own.
    const header = window.document.querySelector("header")!;
    expect(within(header).getByText(/^Updated /)).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Refresh all tiles" })).toBeTruthy();
    const filters = screen.getByRole("toolbar", { name: "Filters" });
    expect(within(filters).queryByRole("button", { name: "Refresh all tiles" })).toBeNull();
    // Tiles compare themselves: the filter row has no comparison.
    expect(within(filters).queryByRole("button", { name: "Compare" })).toBeNull();
  });

  it("compares one tile from its own menu, and saves it on that tile", async () => {
    const user = userEvent.setup();
    const { saves } = api();
    const trend: AnalysisDocument = {
      ...document,
      tiles: [
        ...document.tiles,
        {
          id: "t5",
          title: "Revenue by month",
          dataset: "orders",
          query: { measures: ["revenue"], by: "month" },
          chart: { type: "line", x: "period", y: ["revenue"] },
        },
      ],
    };
    view(dashboard({ document: trend }));
    // A table has nothing to draw an earlier period beside.
    await user.click(screen.getByRole("button", { name: "Options for Orders by region" }));
    expect(screen.queryByRole("group", { name: "Compare" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Options for Revenue by month" }));
    const compare = await screen.findByRole("group", { name: "Compare" });
    await user.click(within(compare).getByRole("menuitemradio", { name: "Previous year" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    const saved = (saves[0]!.document as AnalysisDocument).tiles;
    expect(saved.find((tile) => tile.id === "t5")?.compare).toBe("previous-year");
    expect(saved.filter((tile) => tile.compare)).toHaveLength(1);
  });
});

describe("funnel and retention tiles from the tile editor", { timeout: 20_000 }, () => {
  const activity: DashboardDatasetFields = {
    dataset: "activity",
    label: "activity",
    measures: [],
    dimensions: [
      { name: "userId", label: "User", type: "string", joined: false },
      { name: "eventName", label: "Event", type: "string", joined: false },
      { name: "occurredAt", label: "Occurred", type: "timestamp", joined: false },
    ],
    filters: ["eventName"],
    timeField: true,
    events: { entity: "userId", event: "eventName", time: "occurredAt", properties: ["eventName"] },
  };
  const eq = (value: string) => ({
    kind: "comparison",
    operator: "eq",
    left: { kind: "reference", name: "eventName" },
    right: { kind: "literal", value },
  });
  const range = {
    kind: "comparison",
    operator: "inDateRange",
    left: { kind: "reference", name: "occurredAt" },
    right: { kind: "literal", value: "last 90 days" },
  };
  const funnel = {
    id: "event-1",
    title: "Activation",
    dataset: "activity",
    operation: {
      kind: "funnel" as const,
      steps: [
        { name: "signup", where: [eq("signup")] },
        { name: "query_run", where: [eq("query_run")] },
      ],
      window: "7 day",
      filters: [range],
    },
  };
  const page = (initial: DashboardJson) =>
    render(<DashboardView initial={initial} catalog={catalog} canEdit fields={[activity]} />);

  // The app edits funnels and retention on the tile editor's own page: the bar hands off.
  it("opens a new funnel from Add tile on the tile editor's page", async () => {
    const user = userEvent.setup({ delay: null });
    api();
    push.mockClear();
    page(dashboard());
    await user.click(screen.getByRole("button", { name: "Add tile" }));
    await user.click(await screen.findByRole("menuitem", { name: /Funnel/ }));
    expect(push).toHaveBeenCalledWith(
      `/dashboards/${ID}/tiles/new?kind=funnel&back=${encodeURIComponent(`/dashboards/${ID}`)}`,
    );
    expect(screen.queryByRole("dialog", { name: "Add funnel" })).toBeNull();
  });

  it("opens a saved funnel from Edit tile on the tile editor's page", async () => {
    const user = userEvent.setup({ delay: null });
    const initial = dashboard({ document: { ...document, eventTiles: [funnel] } });
    api(saved, () => initial);
    push.mockClear();
    page(initial);
    const tile = await screen.findByRole("region", { name: "Activation" });
    await user.click(within(tile).getByRole("button", { name: "Edit tile" }));
    expect(push).toHaveBeenCalledWith(
      `/dashboards/${ID}/tiles/event-1?back=${encodeURIComponent(`/dashboards/${ID}`)}`,
    );
    expect(screen.queryByRole("dialog", { name: "Edit funnel" })).toBeNull();
  });
});
