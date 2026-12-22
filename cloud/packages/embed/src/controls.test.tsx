// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dashboard } from "./embed-dashboard";
import type { EmbedClient } from "./client";
import { AnswerCard } from "./components";
import { EmbedProvider } from "./context";
import type {
  Dashboard as StoredDashboard,
  DashboardDocument,
  Answer,
  DatasetQuery,
  EmbedCatalog,
  HostEvent,
  QueryFilter,
  TileResult,
} from "./protocol";
import { tileFromAnswer } from "./ui/dashboard/lib/edits";
import { comparison } from "./ui/query-edit";

afterEach(cleanup);

const catalog = (allowExport: boolean): EmbedCatalog => ({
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
        { name: "shipped_at", type: "timestamp", groupable: true, filterable: true, time: true },
      ],
      measures: [
        { name: "shipments", label: "Shipments", additive: true },
        { name: "revenue", label: "Revenue", additive: true },
      ],
      filters: [
        { name: "carrier", label: "Carrier", type: "string", operators: ["eq", "in"] },
        { name: "shipped", type: "timestamp", operators: ["gte", "lt"] },
      ],
    },
  ],
  dashboard: {
    fields: [
      {
        dataset: "shipments",
        label: "shipments",
        measures: [
          { name: "shipments", label: "Shipments" },
          { name: "revenue", label: "Revenue" },
        ],
        dimensions: [{ name: "carrier", label: "Carrier", type: "string", joined: false }],
        filters: ["carrier", "shipped"],
        timeField: true,
      },
    ],
    filters: [
      {
        dataset: "shipments",
        dateFilter: "shipped",
        filters: [
          {
            name: "carrier",
            label: "Carrier",
            operators: ["eq", "in"],
            type: "string",
            field: "carrier",
          },
          {
            name: "shipped",
            label: "Shipped",
            operators: ["gte", "lt"],
            type: "timestamp",
            field: null,
          },
        ],
        countMeasure: "shipments",
      },
    ],
  },
  permissions: { starterPrompts: [], allowExport, showQuery: true },
});

const answer: Answer = {
  answerId: "a1",
  title: "Shipments by carrier",
  dataset: "shipments",
  query: { measures: ["shipments"], dimensions: ["carrier"] },
  chart: { type: "bar", x: "carrier", y: ["shipments"] },
};

function fakeClient(options: { allowExport?: boolean; analysis?: StoredDashboard } = {}) {
  const mocks = {
    getCatalog: vi.fn(async () => catalog(options.allowExport ?? false)),
    runQuery: vi.fn(async (_dataset: string, query: DatasetQuery) =>
      ["DHL", "UPS"].map((carrier, index) =>
        Object.fromEntries([
          ["carrier", carrier],
          ...(query.measures ?? []).map((measure) => [measure, 10 - index]),
        ]),
      ),
    ),
    sendMessage: vi.fn(),
    createAnalysis: vi.fn(async (document: DashboardDocument) => ({
      id: "an-1",
      title: document.title,
      revision: 1,
    })),
    getAnalysis: vi.fn(async () => options.analysis),
    listDashboards: vi.fn(async () => []),
    runTile: vi.fn<
      (
        target: unknown,
        body: { view?: unknown; pageFilters?: readonly QueryFilter[] },
        signal?: AbortSignal,
      ) => Promise<TileResult>
    >(async () => ({
      rows: [
        { carrier: "DHL", shipments: 10 },
        { carrier: "UPS", shipments: 9 },
      ],
      notes: [],
    })),
    duplicateAnalysis: vi.fn(async () => ({ id: "an-copy", revision: 1 })),
    shareAnalysis: vi.fn(async (_id: string, shared: boolean) => shared),
  };
  Object.assign(mocks, {
    createDashboard: (...args: Parameters<typeof mocks.createAnalysis>) =>
      mocks.createAnalysis(...args),
    getDashboard: (...args: Parameters<typeof mocks.getAnalysis>) => mocks.getAnalysis(...args),
    duplicateDashboard: (...args: Parameters<typeof mocks.duplicateAnalysis>) =>
      mocks.duplicateAnalysis(...args),
    shareDashboard: (...args: Parameters<typeof mocks.shareAnalysis>) =>
      mocks.shareAnalysis(...args),
    runDashboardTile: (
      dashboardId: string,
      tileId: string,
      body: { view?: unknown; pageFilters?: readonly QueryFilter[] },
      signal?: AbortSignal,
    ) => mocks.runTile({ dashboardId, tileId }, body, signal),
    runDraftTile: (
      tile: { id: string },
      body: { view?: unknown; pageFilters?: readonly QueryFilter[] },
      signal?: AbortSignal,
    ) => mocks.runTile({ tile }, body, signal),
  });
  Object.assign(mocks, { identityVersion: 0, onIdentityChange: () => () => {} });
  return mocks as typeof mocks & EmbedClient;
}

describe("inline answer controls", () => {
  it("re-runs an edited query directly, never through the model, and resets", async () => {
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Adjust" }));
    const controls = screen.getByRole("group", { name: "Adjust this answer" });
    await userEvent.click(within(controls).getByRole("button", { name: "Measure: Shipments" }));
    await userEvent.click(screen.getByRole("option", { name: "Revenue" }));
    await waitFor(() =>
      expect(client.runQuery).toHaveBeenLastCalledWith(
        "shipments",
        { measures: ["shipments", "revenue"], dimensions: ["carrier"] },
        expect.any(AbortSignal),
      ),
    );
    expect(client.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText("· Edited")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Back to the original" }));
    expect(screen.queryByText("· Edited")).toBeNull();
  });

  it("adds and removes a filter, and sets a range through the date filter", async () => {
    const client = fakeClient();
    render(
      <EmbedProvider client={client}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Adjust" }));
    await userEvent.click(screen.getByRole("button", { name: "Filter" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Filter value" }), "DHL");
    await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
    await waitFor(() =>
      expect(client.runQuery).toHaveBeenLastCalledWith(
        "shipments",
        { ...answer.query, filters: [comparison("carrier", "eq", "DHL")] },
        expect.any(AbortSignal),
      ),
    );

    await userEvent.click(screen.getByRole("button", { name: /^Range:/ }));
    await userEvent.click(screen.getByRole("option", { name: "Last 30 days" }));
    await waitFor(() => {
      const [, query] = client.runQuery.mock.lastCall!;
      expect((query.filters as QueryFilter[]).map((filter) => filter.operator)).toEqual([
        "eq",
        "gte",
        "lt",
      ]);
    });
    expect(screen.getByRole("button", { name: "Range: Last 30 days" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Remove filter: Carrier is “DHL”" }));
    await waitFor(() => {
      const [, query] = client.runQuery.mock.lastCall!;
      expect(query.filters).toHaveLength(2);
    });
  });

  it("offers downloads only when the permission set allows it", async () => {
    const denied = fakeClient({ allowExport: false });
    const { unmount } = render(
      <EmbedProvider client={denied}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await screen.findByRole("img", { name: "Shipments by carrier" });
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: "Download" })).toBeNull();
    unmount();

    const allowed = fakeClient({ allowExport: true });
    render(
      <EmbedProvider client={allowed}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await screen.findByRole("img", { name: "Shipments by carrier" });
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Download" }));
    expect(await screen.findByRole("menuitem", { name: "CSV" })).toBeTruthy();
  });

  it("adds an answer to a new dashboard and tells the host", async () => {
    const client = fakeClient();
    const events: HostEvent[] = [];
    render(
      <EmbedProvider client={client} onEvent={(event) => events.push(event)}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Add to dashboard" }));
    await userEvent.click(await screen.findByRole("button", { name: "New dashboard…" }));
    expect((await screen.findByRole("status")).textContent).toContain(`Added to ${answer.title}.`);
    expect(client.createAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        title: answer.title,
        tiles: [expect.objectContaining({ dataset: "shipments", query: answer.query })],
      }),
    );
    expect(events).toEqual([{ type: "dashboardSaved", dashboardId: "an-1", revision: 1 }]);
  });
});

const stored = (overrides: Partial<StoredDashboard> = {}): StoredDashboard => ({
  id: "an-1",
  title: "Carriers",
  revision: 3,
  updatedAt: "2026-10-20T00:00:00Z",
  access: "owner",
  sharedAt: null,
  brokenTiles: [],
  brokenFilters: [],
  document: {
    version: 1,
    title: "Carriers",
    tiles: [
      {
        id: "t1",
        ...tileFromAnswer(answer),
      },
      {
        id: "t2",
        title: "Old tile",
        dataset: "shipments",
        query: { measures: ["gone"] },
        chart: { type: "kpi", y: ["gone"] },
      },
    ],
    filters: [{ filter: "carrier", operator: "eq", value: "DHL" }],
  },
  ...overrides,
});

describe("Analysis", () => {
  it("runs each tile on the server with the shared filters and names what a broken tile lacks", async () => {
    const client = fakeClient({
      analysis: stored({
        brokenTiles: [{ tileId: "t2", reason: "fields-missing", missing: ["gone"] }],
      }),
    });
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    expect(await screen.findByRole("button", { name: "Carriers, rename" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Carrier filter: value DHL" })).toBeTruthy();
    await waitFor(() =>
      expect(client.runTile).toHaveBeenCalledWith(
        { dashboardId: "an-1", tileId: "t1" },
        expect.objectContaining({
          view: { filters: [{ filter: "carrier", operator: "eq", value: "DHL" }], dateRange: null },
        }),
        expect.any(AbortSignal),
      ),
    );
    // A broken tile is named, never run.
    expect(screen.getByText(/no longer available: gone/)).toBeTruthy();
    expect(client.runTile).toHaveBeenCalledTimes(1);
    expect(client.runQuery).not.toHaveBeenCalled();
  });

  it("offers a tile's downloads only when the permission set allows them", async () => {
    for (const allowExport of [false, true]) {
      const client = fakeClient({ analysis: stored(), allowExport });
      render(
        <EmbedProvider client={client}>
          <Dashboard id="an-1" />
        </EmbedProvider>,
      );
      const tile = await screen.findByRole("region", { name: "Shipments by carrier" });
      await within(tile).findByRole("img", { name: "Shipments by carrier" });
      if (allowExport) expect(await within(tile).findByRole("button", { name: "Download" }));
      else expect(within(tile).queryByRole("button", { name: "Download" })).toBeNull();
      cleanup();
    }
  });

  it("says so when the permission set doesn't cover the dashboard", async () => {
    const { EmbedRequestError } = await import("./protocol");
    const client = fakeClient();
    client.getAnalysis.mockRejectedValue(
      new EmbedRequestError(403, "HQ_CLOUD_DASHBOARD_NO_ACCESS", "No access."),
    );
    render(
      <EmbedProvider client={client}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    expect(await screen.findByText("You don't have access to this dashboard")).toBeTruthy();
  });
});

describe("page filters", () => {
  const region = comparison("carrier", "eq", "DHL");

  it("narrow every card on a dataset that declares them, as locked chips, and go with messages", async () => {
    const client = fakeClient();
    render(
      <EmbedProvider client={client} pageFilters={[region]}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await waitFor(() =>
      expect(client.runQuery).toHaveBeenLastCalledWith(
        "shipments",
        { ...answer.query, filters: [region] },
        expect.any(AbortSignal),
      ),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Adjust" }));
    const controls = screen.getByRole("group", { name: "Adjust this answer" });
    expect(within(controls).getByLabelText("Locked")).toBeTruthy();
    expect(within(controls).queryByRole("button", { name: /Remove filter/ })).toBeNull();

    // An edit keeps the page filter applied but doesn't store it.
    await userEvent.click(within(controls).getByRole("button", { name: "Show: All" }));
    await userEvent.click(screen.getByRole("option", { name: "Top 10" }));
    await waitFor(() =>
      expect(client.runQuery).toHaveBeenLastCalledWith(
        "shipments",
        { ...answer.query, limit: 10, filters: [region] },
        expect.any(AbortSignal),
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Add to dashboard" }));
    await userEvent.click(await screen.findByRole("button", { name: "New dashboard…" }));
    await waitFor(() =>
      expect(client.createAnalysis).toHaveBeenCalledWith(
        expect.objectContaining({
          tiles: [expect.objectContaining({ query: { ...answer.query, limit: 10 } })],
        }),
      ),
    );
  });

  it("narrow an analysis's tiles on the server, shown as locked chips", async () => {
    const client = fakeClient({
      analysis: stored({ document: { ...stored().document, filters: [] } }),
    });
    render(
      <EmbedProvider client={client} pageFilters={[region]}>
        <Dashboard id="an-1" />
      </EmbedProvider>,
    );
    const filters = await screen.findByRole("toolbar", { name: "Filters" });
    expect(within(filters).getByLabelText("Locked")).toBeTruthy();
    expect(within(filters).getByText("Carrier is “DHL”")).toBeTruthy();
    await waitFor(() =>
      expect(client.runTile).toHaveBeenCalledWith(
        { dashboardId: "an-1", tileId: "t1" },
        expect.objectContaining({ pageFilters: [region] }),
        expect.any(AbortSignal),
      ),
    );
  });

  it("leave datasets that don't declare them alone", async () => {
    const client = fakeClient();
    render(
      <EmbedProvider client={client} pageFilters={[comparison("plan", "eq", "pro")]}>
        <AnswerCard answer={answer} />
      </EmbedProvider>,
    );
    await screen.findByRole("img", { name: "Shipments by carrier" });
    expect(client.runQuery).toHaveBeenLastCalledWith(
      "shipments",
      answer.query,
      expect.any(AbortSignal),
    );
  });
});
