import { describe, expect, it, vi } from "vitest";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { dashboardToolCallbacks } from "./assistant";

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const OTHER = "1c4f0d1e-2b3a-4c5d-8e9f-0a1b2c3d4e5f";
/** A dashboard Sam shared with the project: read-only to user-1. */
const SHARED = "2d5a1e2f-3c4b-4d6e-9f0a-1b2c3d4e5f6a";
const SCOPE = { projectId: "proj-1" };
const VIEWER = { ...SCOPE, userId: "user-1" };

const dataset = (name: string, measures: string[], tenant = false) => ({
  name,
  endpoint: { path: `/${name}`, tenant: { kind: tenant ? "required" : "none" } },
  tenant: { kind: tenant ? "required" : "none" },
  dimensions: [{ name: "region", type: "string", filterable: true, groupable: true }],
  measures: measures.map((measure) => ({ name: measure })),
  filters: [],
  relationships: [],
});
/** A dataset with nothing to filter by. */
const events = { ...dataset("events", ["event_count"]), dimensions: [] };
const DEPLOYMENT = {
  datasets: [
    dataset("orders", ["revenue", "refund_rate"]),
    dataset("accounts", ["seats"], true),
    events,
  ],
} as never;

const DOCUMENT: AnalysisDocument = {
  version: 1,
  title: "Revenue overview",
  tiles: [
    {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi" },
    },
  ],
  filters: [],
};

const kpi = (title: string, dataset: string, measure: string) => ({
  title,
  dataset,
  query: { measures: [measure] },
});

function setup(threadId?: string, allCustomers = false, document = DOCUMENT) {
  const store = {
    MAX_DASHBOARDS_PER_PROJECT: 500,
    countDashboards: vi.fn(async () => 0),
    listDashboards: vi.fn(async () => [
      { id: ID, title: "Revenue overview", tileTypes: ["kpi"], mine: true },
      { id: OTHER, title: "Other", tileTypes: [], mine: true },
      { id: SHARED, title: "Sam's board", tileTypes: ["kpi"], mine: false },
    ]),
    readDashboard: vi.fn(async (_viewer: unknown, id: string) =>
      id === ID || id === SHARED
        ? { id, title: document.title, document, revision: 4, mine: id === ID }
        : null,
    ),
    createDashboard: vi.fn(async (_s: unknown, document: AnalysisDocument) => ({
      id: OTHER,
      title: document.title,
      document,
      revision: 1,
    })),
    saveDashboard: vi.fn(
      async (_s: unknown, id: string, document: AnalysisDocument, revision: number) => ({
        id,
        title: document.title,
        document,
        revision: revision + 1,
      }),
    ),
    setDashboardHomeThread: vi.fn(async () => true),
  };
  const tools = dashboardToolCallbacks({
    scope: SCOPE,
    userId: "user-1",
    readContract: async () => DEPLOYMENT,
    store: store as never,
    allCustomers,
    ...(threadId ? { threadId } : {}),
  });
  return { store, ...tools };
}

describe("dashboardToolCallbacks", () => {
  it("adds a tile as the assistant and records what changed for Undo", async () => {
    const { callbacks, drain, store } = setup();
    const outcome = await callbacks.update(ID, 4, [
      { op: "add_tile", tile: kpi("Refund rate", "orders", "refund_rate") },
    ]);
    expect(outcome).toEqual({ ok: true, analysisId: ID, title: "Revenue overview", revision: 5 });
    expect(store.saveDashboard.mock.calls[0]?.[0]).toEqual(VIEWER);
    expect(store.saveDashboard.mock.calls[0]?.slice(3)).toEqual([4, "assistant"]);
    const [change] = drain();
    expect(change).toMatchObject({ action: "updated", fromRevision: 4, revision: 5 });
    expect(change?.summary).toEqual([{ kind: "+", text: "Tile: Refund rate" }]);
    expect(drain()).toEqual([]);
  });

  it("refuses a field Published doesn't have and points the model at a draft", async () => {
    const { callbacks, store } = setup();
    const outcome = await callbacks.update(ID, 4, [
      { op: "add_tile", tile: kpi("Margin by warehouse", "orders", "gross_margin") },
    ]);
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.message).toMatch(/gross_margin.*propose_draft/);
    expect(store.saveDashboard).not.toHaveBeenCalled();
  });

  it("refuses tenant-scoped datasets for a member who can't read across customers", async () => {
    const { callbacks } = setup();
    const outcome = await callbacks.create("Seats", [kpi("Seats", "accounts", "seats")]);
    expect(!outcome.ok && outcome.message).toMatch(/scoped by tenant/);
  });

  it("builds tiles over tenant-scoped datasets for a member who can (decision 0022)", async () => {
    const { callbacks, store } = setup(undefined, true);
    const outcome = await callbacks.create("Seats", [kpi("Seats", "accounts", "seats")]);
    expect(outcome.ok).toBe(true);
    expect(store.createDashboard).toHaveBeenCalled();
  });

  it("refuses an edit made on an older revision", async () => {
    const { callbacks, store } = setup();
    const outcome = await callbacks.update(ID, 3, [{ op: "rename", title: "New" }]);
    expect(!outcome.ok && outcome.message).toMatch(/now revision 4/);
    expect(store.saveDashboard).not.toHaveBeenCalled();
  });

  it("creates a dashboard from the Production chat", async () => {
    const { callbacks, drain, store } = setup();
    const outcome = await callbacks.create("Weekly revenue", [kpi("Revenue", "orders", "revenue")]);
    expect(outcome).toMatchObject({ ok: true, analysisId: OTHER });
    expect(store.createDashboard).toHaveBeenCalledWith(VIEWER, expect.anything(), "assistant");
    expect(drain()[0]).toMatchObject({ action: "created", revision: 1 });
  });

  it("returns the saved dashboard and honest filter coverage to the assistant", async () => {
    const { callbacks } = setup();
    const outcome = await callbacks.create(
      "Weekly revenue",
      [kpi("Revenue", "orders", "revenue")],
      { pinnedFilters: ["region", "plan"] },
    );
    expect(outcome).toMatchObject({
      ok: true,
      document: { pinnedFilters: ["region"] },
      filterCoverage: [
        { filter: "region", appliesTo: [{ title: "Revenue" }], skipped: [], ignored: [] },
      ],
      warnings: [expect.stringContaining('Filter "plan" was not saved')],
    });
  });

  it("reports coverage and drops unsupported pins when an edit pins filters", async () => {
    const { callbacks, store } = setup();
    const outcome = await callbacks.update(ID, 4, [
      { op: "pin_filters", filters: ["region", "plan"] },
    ]);
    expect(outcome).toMatchObject({
      ok: true,
      document: { pinnedFilters: ["region"] },
      filterCoverage: [
        { filter: "region", appliesTo: [{ title: "Revenue" }], skipped: [], ignored: [] },
      ],
      warnings: [expect.stringContaining('Filter "plan" was not saved')],
    });
    expect(store.saveDashboard.mock.calls[0]?.[2]).toMatchObject({ pinnedFilters: ["region"] });
  });

  it("saves but warns when no dataset supports a pinned filter", async () => {
    const { callbacks, store } = setup();
    const outcome = await callbacks.update(ID, 4, [{ op: "pin_filters", filters: ["plan"] }]);
    expect(outcome).toMatchObject({
      ok: true,
      filterCoverage: [],
      warnings: [expect.stringContaining('Filter "plan" was not saved')],
    });
    expect(store.saveDashboard.mock.calls[0]?.[2]).not.toHaveProperty("pinnedFilters");
  });

  it("names a new tile a pinned filter can't reach", async () => {
    const { callbacks } = setup(undefined, false, { ...DOCUMENT, pinnedFilters: ["region"] });
    const outcome = await callbacks.update(ID, 4, [
      { op: "add_tile", tile: kpi("Events", "events", "event_count") },
    ]);
    expect(outcome).toMatchObject({
      ok: true,
      document: { pinnedFilters: ["region"] },
      filterCoverage: [
        {
          filter: "region",
          appliesTo: [{ id: "t1", title: "Revenue" }],
          skipped: [{ id: expect.any(String), title: "Events" }],
          ignored: [],
        },
      ],
    });
    expect(outcome).not.toHaveProperty("warnings");
  });

  it("offers and edits only the member's own dashboards, never one shared with them", async () => {
    const { callbacks, store } = setup();
    expect((await callbacks.list()).map((item) => item.id)).toEqual([ID, OTHER]);
    expect(await callbacks.get(SHARED)).toBeNull();
    expect(await callbacks.get(ID)).toMatchObject({ id: ID, revision: 4 });
    const outcome = await callbacks.update(SHARED, 4, [{ op: "rename", title: "Mine now" }]);
    expect(!outcome.ok && outcome.message).toMatch(/no dashboard with that id/);
    expect(store.saveDashboard).not.toHaveBeenCalled();
  });

  it("refuses a dashboard filter no tile's dataset has, naming the ones there are", async () => {
    const { callbacks, store } = setup();
    const outcome = await callbacks.update(ID, 4, [
      { op: "set_filters", filters: [{ filter: "plan", operator: "eq", value: "pro" }] },
    ]);
    expect(!outcome.ok && outcome.message).toMatch(/"plan".*Filters these tiles have: region/);
    expect(store.saveDashboard).not.toHaveBeenCalled();
  });

  it("keeps a dashboard filter that was already broken before the edit", async () => {
    const broken = {
      ...DOCUMENT,
      filters: [{ filter: "plan", operator: "eq" as const, value: "pro" }],
    };
    const { callbacks } = setup(undefined, false, broken);
    expect((await callbacks.update(ID, 4, [{ op: "rename", title: "Renamed" }])).ok).toBe(true);
  });

  it("stops saving after the turn's write budget, as the embed does", async () => {
    const { callbacks, store } = setup();
    for (let write = 0; write < 8; write += 1)
      expect((await callbacks.update(ID, 4, [{ op: "rename", title: `R${write}` }])).ok).toBe(true);
    const outcome = await callbacks.update(ID, 4, [{ op: "rename", title: "One more" }]);
    expect(!outcome.ok && outcome.message).toMatch(/as many changes as one message can make/);
    expect(store.saveDashboard).toHaveBeenCalledTimes(8);
  });

  describe("a dashboard's home chat", () => {
    it("makes the chat the home of every dashboard it creates or changes", async () => {
      const { callbacks, store } = setup("thread-1");
      await callbacks.create("Revenue", [kpi("Revenue", "orders", "revenue")]);
      expect(store.setDashboardHomeThread).toHaveBeenLastCalledWith(
        { ...SCOPE, userId: "user-1" },
        OTHER,
        "thread-1",
      );
      await callbacks.update(ID, 4, [{ op: "rename", title: "Renamed" }]);
      expect(store.setDashboardHomeThread).toHaveBeenLastCalledWith(
        { ...SCOPE, userId: "user-1" },
        ID,
        "thread-1",
      );
    });

    it("keeps the change when recording its chat fails, and links nothing without one", async () => {
      const failing = setup("thread-1");
      failing.store.setDashboardHomeThread.mockRejectedValueOnce(new Error("down"));
      vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
      expect((await failing.callbacks.update(ID, 4, [{ op: "rename", title: "x" }])).ok).toBe(true);
      const unlinked = setup();
      await unlinked.callbacks.update(ID, 4, [{ op: "rename", title: "x" }]);
      expect(unlinked.store.setDashboardHomeThread).not.toHaveBeenCalled();
    });
  });
});
