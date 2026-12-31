// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dashboard } from "./embed-dashboard";
import type { EmbedClient } from "./client";
import { EmbedProvider } from "./context";
import {
  EmbedRequestError,
  type Dashboard as StoredDashboard,
  type DashboardDocument,
  type EmbedCatalog,
  type QueryFilter,
  type TileResult,
  type TurnEvent,
} from "./protocol";
import { tileQuery } from "./ui/dashboard/lib/tile-query";
import type { TileRunBody } from "./ui/dashboard/source";
import { EmbedWorkspace } from "./workspace";

afterEach(cleanup);
Element.prototype.scrollTo = () => undefined;

const catalog: EmbedCatalog = {
  datasets: [
    {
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
      ],
      measures: [{ name: "shipments", label: "Shipments", additive: true }],
      filters: [
        { name: "region", label: "Region", type: "string", operators: ["eq", "in"] },
        { name: "shipped", type: "timestamp", operators: ["gte", "lt"] },
      ],
    },
  ],
  dashboard: {
    fields: [
      {
        dataset: "shipments",
        label: "shipments",
        measures: [{ name: "shipments", label: "Shipments" }],
        dimensions: [{ name: "carrier", label: "Carrier", type: "string", joined: false }],
        filters: ["region", "shipped"],
        timeField: true,
      },
    ],
    filters: [
      {
        dataset: "shipments",
        dateFilter: "shipped",
        filters: [
          {
            name: "region",
            label: "Region",
            operators: ["eq", "in"],
            type: "string",
            field: null,
          },
          {
            name: "shipped",
            label: "Shipped",
            operators: ["gte", "lt"],
            type: "timestamp",
            field: null,
          },
        ],
        countMeasure: null,
      },
    ],
  },
  permissions: { starterPrompts: [], allowExport: false, showQuery: true },
};

type TileCall = {
  readonly target: { dashboardId?: string; tileId?: string; tile?: { id: string } };
  readonly body: TileRunBody & {
    view?: { filters: never[]; dateRange?: unknown };
    pageFilters?: readonly QueryFilter[];
  };
  /** The query the server composes: the tile's own with the view applied. */
  readonly query: Record<string, unknown>;
};

const document: DashboardDocument = {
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

const stored = (doc: DashboardDocument, revision: number): StoredDashboard => ({
  id: "an-1",
  title: doc.title,
  document: doc,
  revision,
  updatedAt: "2026-10-21T00:00:00Z",
  access: "owner",
  sharedAt: null,
  brokenTiles: [],
  brokenFilters: [],
});

function fakeClient(turn: TurnEvent[] = []) {
  let current = stored(document, 1);
  const tiles: TileCall[] = [];
  const mocks = {
    tiles,
    /** Runs a tile as the server would: the stored tile (or the draft sent) through the view. */
    runTile: vi.fn(
      async (
        target: TileCall["target"],
        body: TileCall["body"],
        signal?: AbortSignal,
      ): Promise<TileResult> => {
        // As the real client: a run that was abandoned doesn't answer.
        signal?.throwIfAborted();
        const tile =
          target.tile ?? current.document.tiles.find((item) => item.id === target.tileId);
        if (!tile) throw new EmbedRequestError(404, "HQ_CLOUD_DASHBOARD_NOT_FOUND", "Not found.");
        const { query } = tileQuery(
          tile as never,
          { filters: body.view?.filters ?? [], dateRange: (body.view?.dateRange ?? null) as never },
          catalog.dashboard!.filters[0],
          new Date("2026-10-21T12:00:00Z"),
        );
        tiles.push({ target, body, query: query as Record<string, unknown> });
        return {
          rows: [
            { carrier: "DHL", shipments: 5 },
            { carrier: "UPS", shipments: 3 },
          ],
          notes: [],
        };
      },
    ),
    getCatalog: vi.fn(async () => catalog),
    runQuery: vi.fn(async (): Promise<Record<string, unknown>[]> => [
      { carrier: "DHL", shipments: 5 },
      { carrier: "UPS", shipments: 3 },
    ]),
    getAnalysis: vi.fn(async () => current),
    shareAnalysis: vi.fn(async (_id: string, shared: boolean) => shared),
    duplicateAnalysis: vi.fn(async () => ({ ...current, id: "an-2", access: "owner" as const })),
    saveAnalysis: vi.fn(async (_id: string, doc: DashboardDocument, expected: number) => {
      if (expected !== current.revision)
        throw new EmbedRequestError(409, "HQ_CLOUD_DASHBOARD_STALE", "This analysis changed.");
      current = stored(doc, expected + 1);
      return current;
    }),
    listAnalysisVersions: vi.fn(async () => [
      { revision: 2, author: "user" as const, createdAt: "2026-10-21T10:00:00Z" },
      { revision: 1, author: "assistant" as const, createdAt: "2026-10-20T10:00:00Z" },
    ]),
    getAnalysisVersion: vi.fn(async (_id: string, revision: number) => ({
      revision,
      author: "assistant" as const,
      createdAt: "",
      document: { ...document, title: "Carriers (first)" },
    })),
    listAnalyses: vi.fn(async () => [
      { id: "an-1", title: "Carriers", tileCount: 2, updatedAt: "2026-10-21T00:00:00Z" },
    ]),
    threadList: vi.fn(async () => ({ threads: [], retentionDays: 30 })),
    createThread: vi.fn(async () => ({ id: "t1", title: "New chat", lastActivityAt: "" })),
    getThread: vi.fn(),
    sendMessage: vi.fn(async function* () {
      yield* turn;
    }),
    /** Someone else saves meanwhile, e.g. the assistant in another tab. */
    bumpElsewhere: () => {
      current = stored(current.document, current.revision + 1);
    },
  };
  Object.assign(mocks, {
    getDashboard: (...args: Parameters<typeof mocks.getAnalysis>) => mocks.getAnalysis(...args),
    saveDashboard: (...args: Parameters<typeof mocks.saveAnalysis>) => mocks.saveAnalysis(...args),
    shareDashboard: (...args: Parameters<typeof mocks.shareAnalysis>) =>
      mocks.shareAnalysis(...args),
    duplicateDashboard: (...args: Parameters<typeof mocks.duplicateAnalysis>) =>
      mocks.duplicateAnalysis(...args),
    listDashboardVersions: (...args: Parameters<typeof mocks.listAnalysisVersions>) =>
      mocks.listAnalysisVersions(...args),
    getDashboardVersion: (...args: Parameters<typeof mocks.getAnalysisVersion>) =>
      mocks.getAnalysisVersion(...args),
    listDashboards: (...args: Parameters<typeof mocks.listAnalyses>) => mocks.listAnalyses(...args),
    runDashboardTile: (
      dashboardId: string,
      tileId: string,
      body: TileCall["body"],
      signal?: AbortSignal,
    ) => mocks.runTile({ dashboardId, tileId }, body, signal),
    runDraftTile: (tile: { id: string }, body: TileCall["body"], signal?: AbortSignal) =>
      mocks.runTile({ tile }, body, signal),
  });
  Object.assign(mocks, { identityVersion: 0, onIdentityChange: () => () => {} });
  return mocks as typeof mocks & EmbedClient;
}

describe("editing an analysis", () => {
  it("runs each saved tile on the server as the end user, near the viewport", async () => {
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    await waitFor(() => expect(client.tiles).toHaveLength(2));
    expect(await screen.findByRole("img", { name: "By carrier" })).toBeTruthy();
    expect(client.tiles.map((call) => call.target)).toEqual([
      { dashboardId: "an-1", tileId: "a" },
      { dashboardId: "an-1", tileId: "b" },
    ]);
    // Never a plain query for a tile: the server shapes it.
    expect(client.runQuery).not.toHaveBeenCalled();
  });

  it("renames, removes a tile and saves the viewer's date range as the default", async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Carriers, rename" }));
    const input = screen.getByRole("textbox", { name: "Dashboard title" });
    await user.clear(input);
    await user.type(input, "Carrier review{Enter}");
    await waitFor(() =>
      expect(client.saveAnalysis).toHaveBeenLastCalledWith(
        "an-1",
        expect.objectContaining({ title: "Carrier review" }),
        1,
      ),
    );
    expect(await screen.findByRole("button", { name: "Carrier review, rename" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Options for Shipments" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() =>
      expect(client.saveAnalysis.mock.lastCall![1].tiles.map((t: { id: string }) => t.id)).toEqual([
        "b",
      ]),
    );

    // A date range is the viewer's own view until they save it as the default.
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.click(await screen.findByRole("option", { name: "Date" }));
    await user.click(await screen.findByRole("option", { name: "Last 7 days" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(client.tiles.at(-1)!.body.view?.dateRange).toEqual({ preset: "last-7-days" }),
    );
    // The range reaches the tile's query through the date filter.
    expect(client.tiles.at(-1)!.query.filters).toEqual([
      expect.objectContaining({ operator: "gte" }),
      expect.objectContaining({ operator: "lt" }),
    ]);
    const saves = client.saveAnalysis.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Save as default view" }));
    await waitFor(() => expect(client.saveAnalysis).toHaveBeenCalledTimes(saves + 1));
    expect(client.saveAnalysis.mock.lastCall![1].dateRange).toEqual({ preset: "last-7-days" });
  });

  it("refuses a save over someone else's change and offers a reload", async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    await screen.findByRole("button", { name: "Carriers, rename" });
    client.bumpElsewhere();
    await user.click(screen.getByRole("button", { name: "Options for Shipments" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move later" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Someone changed this dashboard");
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByText(/Someone changed this dashboard/)).toBeNull());
  });

  it("previews an earlier version and restores it as a new one", async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Dashboard actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Version history" }));
    await user.click(await screen.findByRole("button", { name: /v2/ }));
    expect(await screen.findByRole("heading", { name: "Carriers (first)" })).toBeTruthy();
    // A preview isn't editable, and its tiles run as they were, not as saved now.
    expect(screen.queryByRole("button", { name: "Options for Shipments" })).toBeNull();
    await waitFor(() => expect(client.tiles.some((call) => call.target.tile)).toBe(true));
    await user.click(screen.getByRole("button", { name: "Restore this version" }));
    await waitFor(() =>
      expect(client.saveAnalysis).toHaveBeenCalledWith(
        "an-1",
        expect.objectContaining({ title: "Carriers (first)" }),
        1,
      ),
    );
  });

  it("is read-only for a viewer, who can duplicate it to edit", async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    client.getAnalysis.mockResolvedValue({ ...stored(document, 1), access: "viewer" });
    const onDuplicate = vi.fn();
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" onDuplicate={onDuplicate} />
      </EmbedProvider>,
    );
    expect(await screen.findByText("Shared with you")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Carriers, rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Options for Shipments" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Dashboard actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Duplicate to edit" }));
    await waitFor(() => expect(onDuplicate).toHaveBeenCalledWith("an-2"));
  });

  it("shares within the tenant and copies the host's link once shared", async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" shareUrl={(id) => `https://app.example/dashboards/${id}`} />
      </EmbedProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Dashboard actions" }));
    expect(screen.queryByRole("menuitem", { name: "Copy link" })).toBeNull();
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /Share with your team/ }));
    await waitFor(() => expect(client.shareAnalysis).toHaveBeenCalledWith("an-1", true));
    // Sharing is a toggle: the menu stays open, now with the link.
    await user.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("https://app.example/dashboards/an-1");
  });
});

describe("the analysis panel", () => {
  it("opens what the assistant built, and adds an answer to it", async () => {
    const client = fakeClient([
      { type: "activity", label: "Running a query" },
      {
        type: "answer",
        rowCount: 2,
        answerId: "q1",
        title: "Revenue by carrier",
        dataset: "shipments",
        query: { measures: ["shipments"], dimensions: ["carrier"] },
        chart: { type: "bar", x: "carrier", y: ["shipments"] },
      },
      {
        type: "dashboard",
        action: "created",
        dashboardId: "an-1",
        title: "Carriers",
        revision: 1,
      },
      { type: "text", delta: "I made an analysis." },
      { type: "done" },
    ]);
    const onDashboardChange = vi.fn();
    render(
      <EmbedProvider client={client}>
        <EmbedWorkspace threadId="t1" onDashboardChange={onDashboardChange} />
      </EmbedProvider>,
    );
    client.getThread.mockResolvedValue({ id: "t1", title: "t", items: [] });
    await userEvent.type(await screen.findByRole("textbox"), "Build me a carrier view{Enter}");
    expect(await screen.findByText(/Created the dashboard/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onDashboardChange).toHaveBeenCalledWith("an-1");
    const panel = await screen.findByRole("region", { name: "Dashboard panel" });
    expect(await within(panel).findByRole("heading", { name: /Carriers/ })).toBeTruthy();

    // With an analysis open, each message names it so the assistant can add to it.
    await userEvent.type(screen.getByRole("textbox"), "Add on-time rate{Enter}");
    await waitFor(() =>
      expect(client.sendMessage).toHaveBeenLastCalledWith(
        "t1",
        "Add on-time rate",
        expect.any(AbortSignal),
        { dashboardId: "an-1" },
      ),
    );

    const [card] = await screen.findAllByRole("region", { name: "Answer: Revenue by carrier" });
    if (!card) throw new Error("No answer card.");
    // "Add to dashboard" lists the person's dashboards, as in the app's chat.
    await userEvent.click(within(card).getByRole("button", { name: "More actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Add to dashboard" }));
    const picker = await screen.findByRole("list", { name: "Dashboards" });
    await userEvent.click(await within(picker).findByRole("button", { name: "Carriers" }));
    await waitFor(() =>
      expect(
        client.saveAnalysis.mock.lastCall![1].tiles.map((t: { title: string }) => t.title),
      ).toEqual(["Shipments", "By carrier", "Revenue by carrier"]),
    );
    expect((await screen.findByRole("status")).textContent).toContain("Added to Carriers.");
  });
});

describe("loading a large analysis", () => {
  it("runs at most four tiles at once, so one analysis can't flood the gateway", async () => {
    const client = fakeClient();
    let running = 0;
    let most = 0;
    client.runTile.mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return { rows: [{ carrier: "DHL", shipments: 1 }], notes: [] };
    });
    const big: DashboardDocument = {
      ...document,
      tiles: Array.from({ length: 24 }, (_, index) => ({
        ...document.tiles[0]!,
        id: `t${index}`,
        title: `Tile ${index}`,
        query: { measures: ["shipments"], limit: index + 1 },
      })),
    };
    client.getAnalysis.mockResolvedValue(stored(big, 1));
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    await waitFor(() => expect(client.runTile).toHaveBeenCalledTimes(24), { timeout: 3_000 });
    expect(most).toBeLessThanOrEqual(4);
  });
});
