import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { handleDashboardsRequest } from "./handler";
import { memoryTileStore, tileCache, type TileCache } from "./tile-cache";

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const SCOPE = { projectId: "proj-1" };
const VIEWER = { ...SCOPE, userId: "user-1" };
const ORIGIN = "https://cloud.hypequery.com";

const tile = (id: string, dataset: string, measures: string[]) => ({
  id,
  title: id,
  dataset,
  query: { measures },
  chart: { type: "kpi" },
});
const DOCUMENT = {
  version: 1,
  title: "Revenue overview",
  tiles: [tile("t1", "orders", ["revenue"])],
  filters: [],
};

const dataset = (name: string, measures: string[], tenant = false) => ({
  name,
  endpoint: { path: `/${name}`, tenant: { kind: tenant ? "required" : "none" } },
  tenant: { kind: tenant ? "required" : "none", ...(tenant ? { field: "account_id" } : {}) },
  dimensions: [],
  measures: measures.map((measure) => ({ name: measure })),
  filters: [],
  relationships: [],
});

/** Orders with a time field, so the dashboard's date range bounds it. */
const timedOrders = {
  ...dataset("orders", ["revenue"]),
  timeField: "createdAt",
  dimensions: [{ name: "createdAt", type: "timestamp", groupable: true }],
  filters: [{ name: "created", field: "createdAt", operators: ["gte", "lt", "between"] }],
};
const timedContract = { readContract: async () => ({ deployment: { datasets: [timedOrders] } }) };
const MARCH = { from: "2026-03-01", to: "2026-03-31" };

const stored = (overrides: Record<string, unknown> = {}) => ({
  id: ID,
  title: "Revenue overview",
  document: DOCUMENT,
  revision: 2,
  mine: true,
  shared: false,
  sharedAt: null,
  createdBy: { id: "user-1", name: "Luke" },
  updatedBy: { id: "user-1", name: "Luke" },
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});
const SAM = { id: "user-2", name: "Sam" };
/** Sam's dashboard, shared with the project: read-only to user-1. */
const sharedBySam = () =>
  stored({ mine: false, shared: true, sharedAt: new Date(), createdBy: SAM, updatedBy: SAM });

const THEME = {
  palette: "ocean",
  custom: null,
  revision: 3,
  updatedBy: { id: "user-1", name: "Luke" },
  updatedAt: "2026-10-28T09:00:00.000Z",
};

function setup(
  role = "member",
  overrides: Record<string, unknown> = {},
  themeOverrides: Record<string, unknown> = {},
) {
  const themeStore = {
    readDashboardTheme: vi.fn(async () => THEME),
    saveDashboardTheme: vi.fn(async (_scope, theme) => ({ ...THEME, ...theme, revision: 4 })),
    ...themeOverrides,
  };
  const store = {
    MAX_DASHBOARDS_PER_PROJECT: 500,
    countDashboards: vi.fn(async () => 0),
    listDashboards: vi.fn(async () => []),
    readDashboard: vi.fn(async (): Promise<unknown> => stored()),
    createDashboard: vi.fn(async (_viewer, document) => stored({ document, revision: 1 })),
    saveDashboard: vi.fn(async (_s, _i, document) => stored({ document, revision: 3 })),
    deleteDashboard: vi.fn(async () => true),
    setDashboardShared: vi.fn(async (_viewer, _id, shared: boolean) =>
      stored({ shared, sharedAt: shared ? new Date() : null }),
    ),
    duplicateDashboard: vi.fn(async () =>
      stored({ id: "8e1d3d2f-4c9b-4a7f-8b62-3d5e7f9a1b2c", title: "Revenue overview (copy)" }),
    ),
    listDashboardVersions: vi.fn(async () => [{ revision: 2, author: "user" }]),
    readDashboardVersion: vi.fn(async () => ({ revision: 1, document: DOCUMENT })),
    ...overrides,
  };
  const readContract = vi.fn(async () => ({
    deployment: {
      datasets: [dataset("orders", ["revenue"]), dataset("accounts", ["seats"], true)],
    },
  }));
  const deps = {
    authorize: vi.fn(async () => ({
      userId: "user-1",
      role,
      scope: SCOPE,
      target: { project: "acme", environment: "production" },
    })) as never,
    store: store as never,
    themeStore: themeStore as never,
    loadView: vi.fn(async (input: { dashboardId: string }) =>
      input.dashboardId === ID ? { dashboard: { id: ID }, version: "v3" } : null,
    ) as never,
    readContract: readContract as never,
    loadFields: vi.fn(async () => ({ fields: [{ dataset: "orders" }], catalog: [] })) as never,
    // Each test runs its tiles afresh; the cache has its own test below.
    tileCache: null as TileCache | null,
    readCacheSeconds: vi.fn(async () => null as number | null),
  };
  const call = (
    method: string,
    path: string[] = [],
    body?: unknown,
    origin: string | null = ORIGIN,
  ) =>
    handleDashboardsRequest(
      new Request(`${ORIGIN}/api/dashboards/${path.join("/")}`, {
        method,
        headers: {
          ...(origin ? { origin } : {}),
          ...(method === "GET" ? { "sec-fetch-site": "same-origin" } : {}),
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      path,
      deps,
    );
  return { store, themeStore, readContract, deps, call };
}

describe("handleDashboardsRequest", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  });

  it("serves what a dashboard renders with, for the chat's side pane", async () => {
    const { call, deps } = setup();
    const response = await call("GET", [ID, "view"]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ view: { dashboard: { id: ID }, version: "v3" } });
    expect(deps.loadView).toHaveBeenCalledWith({
      projectId: SCOPE.projectId,
      target: { project: "acme", environment: "production" },
      userId: "user-1",
      role: "member",
      dashboardId: ID,
    });
    // Someone else's private dashboard, or none: 404, as for the dashboard itself.
    expect((await call("GET", ["8e1d3d2f-4c9b-4a7f-8b62-3d5e7f9a1b2c", "view"])).status).toBe(404);
    expect((await call("POST", [ID, "view"], {})).status).toBe(405);
  });

  it("serves the tile editor's fields for the caller's role, for changing a chat answer", async () => {
    const { call, deps } = setup();
    const response = await call("GET", ["fields"]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ fields: [{ dataset: "orders" }], catalog: [] });
    expect(deps.loadFields).toHaveBeenCalledWith({
      target: { project: "acme", environment: "production" },
      role: "member",
    });
    expect((await call("POST", ["fields"], {})).status).toBe(405);
  });

  it("refuses cross-origin mutations", async () => {
    const { call, store } = setup();
    const response = await call("POST", [], { document: DOCUMENT }, "https://evil.example");
    expect(response.status).toBe(403);
    expect(store.createDashboard).not.toHaveBeenCalled();
  });

  it("refuses signed-out callers", async () => {
    const { call, deps } = setup();
    (deps.authorize as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    expect((await call("GET")).status).toBe(401);
  });

  describe("role matrix", () => {
    it.each([
      ["owner", 200, 201],
      ["admin", 200, 201],
      ["member", 200, 201],
      // Analysts keep their own dashboards (chat:ask).
      ["analyst", 200, 201],
      ["unknown", 403, 403],
    ])("%s: list %i, create %i", async (role, list, create) => {
      const { call } = setup(role);
      expect((await call("GET")).status).toBe(list);
      expect((await call("POST", [], { document: DOCUMENT })).status).toBe(create);
    });

    it("lets the owner delete", async () => {
      const { call, store } = setup("member");
      expect((await call("DELETE", [ID])).status).toBe(204);
      expect(store.deleteDashboard).toHaveBeenCalledWith(VIEWER, ID, { moderate: false });
    });

    it("refuses a Developer deleting a dashboard someone else shared", async () => {
      const { call, store } = setup("member", { readDashboard: vi.fn(async () => sharedBySam()) });
      const response = await call("DELETE", [ID]);
      expect(response.status).toBe(403);
      expect((await response.json()).error).toMatch(/owner or an Admin/);
      expect(store.deleteDashboard).not.toHaveBeenCalled();
    });

    it.each(["admin", "owner"])(
      "lets an %s delete a dashboard someone else shared",
      async (role) => {
        const { call, store } = setup(role, { readDashboard: vi.fn(async () => sharedBySam()) });
        expect((await call("DELETE", [ID])).status).toBe(204);
        expect(store.deleteDashboard).toHaveBeenCalledWith(VIEWER, ID, { moderate: true });
      },
    );
  });

  describe("ownership and sharing", () => {
    it("lists the caller's own and shared dashboards", async () => {
      const { call, store } = setup();
      expect((await call("GET")).status).toBe(200);
      expect(store.listDashboards).toHaveBeenCalledWith(VIEWER);
    });

    it("lets the owner edit their dashboard", async () => {
      const { call, store } = setup("member");
      const response = await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 2 });
      expect(response.status).toBe(200);
      expect(store.saveDashboard).toHaveBeenCalledWith(VIEWER, ID, DOCUMENT, 2, "user");
    });

    it("opens a dashboard someone else shared, read-only", async () => {
      const { call, store } = setup("member", { readDashboard: vi.fn(async () => sharedBySam()) });
      const read = await call("GET", [ID]);
      expect(read.status).toBe(200);
      expect((await read.json()).dashboard).toMatchObject({ mine: false, shared: true });
      expect(store.readDashboard).toHaveBeenCalledWith(VIEWER, ID);

      const writes = [
        await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 2 }),
        await call("POST", [ID, "restore"], { revision: 1, expectedRevision: 2 }),
        await call("POST", [ID, "share"]),
        await call("DELETE", [ID, "share"]),
        await call("GET", [ID, "versions"]),
        await call("GET", [ID, "versions", "1"]),
      ];
      for (const response of writes) {
        expect(response.status).toBe(403);
        expect((await response.json()).error).toMatch(/Only its owner can change/);
      }
      expect(store.saveDashboard).not.toHaveBeenCalled();
      expect(store.setDashboardShared).not.toHaveBeenCalled();
      expect(store.listDashboardVersions).not.toHaveBeenCalled();
    });

    it("returns 404 for someone else's private dashboard, whatever the request", async () => {
      const { call, store } = setup("admin", {
        readDashboard: vi.fn(async () => null),
        duplicateDashboard: vi.fn(async () => null),
      });
      const requests = [
        await call("GET", [ID]),
        await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 2 }),
        await call("DELETE", [ID]),
        await call("POST", [ID, "share"]),
        await call("POST", [ID, "duplicate"]),
        await call("POST", [ID, "restore"], { revision: 1, expectedRevision: 2 }),
        await call("GET", [ID, "versions"]),
      ];
      expect(requests.map((response) => response.status)).toEqual([
        404, 404, 404, 404, 404, 404, 404,
      ]);
      expect(store.saveDashboard).not.toHaveBeenCalled();
      expect(store.deleteDashboard).not.toHaveBeenCalled();
      expect(store.setDashboardShared).not.toHaveBeenCalled();
    });

    it("shares the owner's dashboard and stops sharing it", async () => {
      const { call, store } = setup();
      const shared = await call("POST", [ID, "share"]);
      expect(shared.status).toBe(200);
      expect((await shared.json()).dashboard.shared).toBe(true);
      expect(store.setDashboardShared).toHaveBeenLastCalledWith(VIEWER, ID, true);
      const unshared = await call("DELETE", [ID, "share"]);
      expect(unshared.status).toBe(200);
      expect((await unshared.json()).dashboard.shared).toBe(false);
      expect(store.setDashboardShared).toHaveBeenLastCalledWith(VIEWER, ID, false);
      expect((await call("PUT", [ID, "share"])).status).toBe(405);
    });

    it("lets an Analyst share their own dashboard, and refuses a role without dashboards", async () => {
      const { call, store } = setup("analyst");
      expect((await call("POST", [ID, "share"])).status).toBe(200);
      expect(store.setDashboardShared).toHaveBeenLastCalledWith(
        { ...VIEWER, userId: VIEWER.userId },
        ID,
        true,
      );
      const outsider = setup("unknown");
      expect((await outsider.call("POST", [ID, "share"])).status).toBe(403);
      expect(outsider.store.setDashboardShared).not.toHaveBeenCalled();
    });

    it("duplicates a shared dashboard into the caller's own copy", async () => {
      const { call, store } = setup("member", { readDashboard: vi.fn(async () => sharedBySam()) });
      const response = await call("POST", [ID, "duplicate"]);
      expect(response.status).toBe(201);
      expect((await response.json()).dashboard).toMatchObject({
        title: "Revenue overview (copy)",
        mine: true,
        shared: false,
      });
      expect(store.duplicateDashboard).toHaveBeenCalledWith(VIEWER, ID);
      expect((await call("GET", [ID, "duplicate"])).status).toBe(405);
    });

    it("refuses a duplicate past the per-project cap", async () => {
      const { call, store } = setup("member", { countDashboards: vi.fn(async () => 500) });
      expect((await call("POST", [ID, "duplicate"])).status).toBe(409);
      expect(store.duplicateDashboard).not.toHaveBeenCalled();
    });
  });

  it("creates a dashboard as the caller", async () => {
    const { call, store } = setup();
    const response = await call("POST", [], { document: DOCUMENT });
    expect(response.status).toBe(201);
    expect(store.createDashboard).toHaveBeenCalledWith(VIEWER, DOCUMENT, "user");
  });

  it("refuses an invalid document", async () => {
    const { call, store } = setup();
    const response = await call("POST", [], { document: { ...DOCUMENT, version: 2 } });
    expect(response.status).toBe(400);
    expect(store.createDashboard).not.toHaveBeenCalled();
  });

  it("accepts tiles over tenant-scoped datasets: members read across customers (decision 0022)", async () => {
    const { call, store } = setup();
    const response = await call("POST", [], {
      document: { ...DOCUMENT, tiles: [tile("t1", "accounts", ["seats"])] },
    });
    expect(response.status).toBe(201);
    expect(store.createDashboard).toHaveBeenCalled();
  });

  it("refuses a stale save and returns the current dashboard", async () => {
    const { call } = setup("member", { saveDashboard: vi.fn(async () => "stale") });
    const response = await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 1 });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toMatch(/changed this dashboard/);
    expect(body.dashboard.revision).toBe(2);
  });

  it("returns 404 for a dashboard in another project", async () => {
    const { call } = setup("member", {
      readDashboard: vi.fn(async () => null),
      saveDashboard: vi.fn(async () => null),
    });
    expect((await call("GET", [ID])).status).toBe(404);
    expect((await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 1 })).status).toBe(404);
  });

  it("reports tiles over removed fields as broken, not tiles over tenant-scoped datasets", async () => {
    const { call } = setup("member", {
      readDashboard: vi.fn(async () =>
        stored({
          document: {
            ...DOCUMENT,
            tiles: [
              tile("ok", "orders", ["revenue"]),
              tile("gone", "orders", ["margin"]),
              tile("scoped", "accounts", ["seats"]),
            ],
          },
        }),
      ),
    });
    const body = await (await call("GET", [ID])).json();
    expect(body.dashboard.brokenTiles).toEqual([
      { tileId: "gone", reason: "fields-missing", missing: ["margin"] },
    ]);
  });

  it("marks every tile broken until something is published", async () => {
    const { call, readContract } = setup();
    readContract.mockResolvedValueOnce(undefined as never);
    const body = await (await call("GET", [ID])).json();
    expect(body.dashboard.brokenTiles).toEqual([
      { tileId: "t1", reason: "dataset-unavailable", missing: [] },
    ]);
  });

  it("restores an older version as a new revision", async () => {
    const { call, store } = setup();
    const response = await call("POST", [ID, "restore"], { revision: 1, expectedRevision: 2 });
    expect(response.status).toBe(200);
    expect(store.saveDashboard).toHaveBeenCalledWith(VIEWER, ID, DOCUMENT, 2, "user");
  });

  it("lists and reads versions", async () => {
    const { call } = setup();
    expect((await (await call("GET", [ID, "versions"])).json()).versions).toHaveLength(1);
    expect((await (await call("GET", [ID, "versions", "1"])).json()).version.revision).toBe(1);
    expect((await call("GET", [ID, "versions", "nope"])).status).toBe(404);
  });

  it("refuses past the per-project cap", async () => {
    const { call, store } = setup("member", { countDashboards: vi.fn(async () => 500) });
    expect((await call("POST", [], { document: DOCUMENT })).status).toBe(409);
    expect(store.createDashboard).not.toHaveBeenCalled();
  });

  describe("theme", () => {
    const save = { theme: { palette: "forest" }, expectedRevision: 3 };

    it.each([
      ["owner", 200, 200],
      ["admin", 200, 200],
      ["member", 200, 200],
      // The theme is the project's: Analysts read it, editors set it.
      ["analyst", 200, 403],
    ])("%s: read %i, save %i", async (role, read, write) => {
      const { call } = setup(role);
      expect((await call("GET", ["theme"])).status).toBe(read);
      expect((await call("PUT", ["theme"], save)).status).toBe(write);
    });

    it("reads the project's theme", async () => {
      const { call, themeStore } = setup();
      const body = await (await call("GET", ["theme"])).json();
      expect(body.theme.palette).toBe("ocean");
      expect(themeStore.readDashboardTheme).toHaveBeenCalledWith(SCOPE);
    });

    it("saves as the caller at the expected revision", async () => {
      const { call, themeStore } = setup();
      const response = await call("PUT", ["theme"], save);
      expect(response.status).toBe(200);
      expect((await response.json()).theme.revision).toBe(4);
      expect(themeStore.saveDashboardTheme).toHaveBeenCalledWith(
        SCOPE,
        { palette: "forest", custom: null },
        3,
        "user-1",
      );
    });

    it("refuses a stale save and returns the current theme", async () => {
      const { call } = setup("member", {}, { saveDashboardTheme: vi.fn(async () => "stale") });
      const response = await call("PUT", ["theme"], save);
      expect(response.status).toBe(409);
      expect((await response.json()).theme.revision).toBe(3);
    });

    it("refuses invalid colours, cross-origin saves and other methods", async () => {
      const { call, themeStore } = setup();
      const bad = { theme: { palette: "custom", custom: { light: ["red"], dark: [] } } };
      expect((await call("PUT", ["theme"], { ...bad, expectedRevision: 0 })).status).toBe(400);
      expect((await call("PUT", ["theme"], save, "https://evil.example")).status).toBe(403);
      expect((await call("DELETE", ["theme"])).status).toBe(405);
      expect((await call("GET", ["theme", "x"])).status).toBe(404);
      expect(themeStore.saveDashboardTheme).not.toHaveBeenCalled();
    });
  });
});

describe("tile queries on the server", () => {
  // The handler loads the SQL formatter on first use. On a busy machine that
  // import alone can outlast a test's five seconds, so it is paid for here.
  beforeAll(async () => {
    await import("./tile-sql");
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  });

  function withRunner(role = "member", overrides: Record<string, unknown> = {}) {
    const ran: { dataset: string; query: Record<string, unknown> }[] = [];
    const run = vi.fn(async (dataset: string, query: Record<string, unknown>) => {
      ran.push({ dataset, query });
      return { ok: true as const, rows: [{ revenue: 42 }] };
    });
    const context = setup(role, overrides);
    Object.assign(context.deps, { runQuery: vi.fn(() => run) });
    return { ...context, run, ran };
  }

  it("runs a saved tile as the member, reading the tile from the dashboard", async () => {
    const { call, ran, deps } = withRunner();
    const response = await call("POST", [ID, "tiles", "t1", "query"], { view: { filters: [] } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rows: [{ revenue: 42 }], notes: [] });
    expect(ran).toEqual([{ dataset: "orders", query: { measures: ["revenue"], limit: 100 } }]);
    expect(
      (deps as unknown as { runQuery: ReturnType<typeof vi.fn> }).runQuery,
    ).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1" }), expect.any(Request));
  });

  it("runs a dashboard shared with the member, and 404s one it can't see", async () => {
    const shared = withRunner("member", { readDashboard: vi.fn(async () => sharedBySam()) });
    expect((await shared.call("POST", [ID, "tiles", "t1", "query"], {})).status).toBe(200);
    const hidden = withRunner("member", { readDashboard: vi.fn(async () => null) });
    expect((await hidden.call("POST", [ID, "tiles", "t1", "query"], {})).status).toBe(404);
    expect(hidden.run).not.toHaveBeenCalled();
  });

  it("404s a tile the dashboard doesn't have", async () => {
    const { call, run } = withRunner();
    expect((await call("POST", [ID, "tiles", "nope", "query"], {})).status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a body that would change the tile rather than view it", async () => {
    const { call, run } = withRunner();
    const forged = { view: { filters: [] }, query: { measures: ["secret"] } };
    expect((await call("POST", [ID, "tiles", "t1", "query"], forged)).status).toBe(400);
    const deep = { page: { offset: 1_000_000, limit: 25 } };
    expect((await call("POST", [ID, "tiles", "t1", "query"], deep)).status).toBe(400);
    expect(run).not.toHaveBeenCalled();
  });

  it("404s a tile whose dataset Published no longer has", async () => {
    const { call, run } = withRunner("member", {
      readDashboard: vi.fn(async () =>
        stored({ document: { ...DOCUMENT, tiles: [tile("t1", "removed", ["seats"])] } }),
      ),
    });
    expect((await call("POST", [ID, "tiles", "t1", "query"], {})).status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it("previews an unsaved tile for the editor", async () => {
    const { call, ran } = withRunner();
    const response = await call("POST", ["tiles", "query"], {
      tile: tile("draft", "orders", ["revenue"]),
    });
    expect(response.status).toBe(200);
    expect(ran[0]?.dataset).toBe("orders");
    expect((await call("GET", ["tiles", "query"])).status).toBe(405);
  });

  it("shows editors the SQL each query of an unsaved tile runs, and no one else", async () => {
    const compiled = (sql: string) => ({
      ok: true as const,
      compilation: { sql, parameters: ["paid"], activationRevision: "a".repeat(64), preflight: [] },
    });
    for (const role of ["owner", "admin", "member"]) {
      const context = withRunner(role);
      const compile = vi.fn(async () => compiled("SELECT sum(amount) FROM shop.orders"));
      Object.assign(context.deps, { compileQuery: vi.fn(() => compile) });
      const response = await context.call("POST", ["tiles", "sql"], {
        tile: tile("draft", "orders", ["revenue"]),
        view: { filters: [] },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        // Laid out clause by clause; nothing but whitespace changes.
        statements: [
          {
            sql: "SELECT\n  sum(amount)\nFROM\n  shop.orders",
            parameters: ["paid"],
            preflight: [],
          },
        ],
      });
      // Compiled exactly as it ran: the same dataset and query.
      expect(compile).toHaveBeenCalledWith("orders", context.ran[0]!.query, expect.anything());
    }
    const analyst = withRunner("analyst");
    const compile = vi.fn();
    Object.assign(analyst.deps, { compileQuery: vi.fn(() => compile) });
    const refused = await analyst.call("POST", ["tiles", "sql"], {
      tile: tile("draft", "orders", ["revenue"]),
    });
    expect(refused.status).toBe(403);
    expect(compile).not.toHaveBeenCalled();
    expect(analyst.run).not.toHaveBeenCalled();
  });

  it("keeps a tile's SQL when the tile itself fails to run", async () => {
    const context = setup("owner");
    Object.assign(context.deps, {
      runQuery: vi.fn(() => async () => ({
        ok: false as const,
        status: 400,
        message: "ClickHouse has no column amount.",
      })),
      compileQuery: vi.fn(() => async () => ({
        ok: true as const,
        compilation: {
          sql: "SELECT sum(amount) FROM shop.orders",
          parameters: [],
          activationRevision: "a".repeat(64),
          preflight: [],
        },
      })),
    });
    const response = await context.call("POST", ["tiles", "sql"], {
      tile: tile("draft", "orders", ["revenue"]),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      statements: [{ sql: expect.stringContaining("shop.orders") }],
      error: expect.any(String),
    });
  });

  it("compares a tile over time with its earlier period, drawing it so", async () => {
    const { call, ran, deps } = withRunner();
    Object.assign(deps, timedContract);
    const trend = {
      ...tile("trend", "orders", ["revenue"]),
      query: { measures: ["revenue"], by: "month" },
      chart: { type: "line", x: "period", y: ["revenue"] },
    };
    const response = await call("POST", ["tiles", "query"], {
      tile: { ...trend, compare: "previous-year" },
      // A page from before tiles compared themselves still sends one: it's ignored.
      view: { filters: [], compare: "previous-period", dateRange: MARCH },
    });
    expect(response.status).toBe(200);
    expect(ran[0]!.query.calculations).toEqual([
      { name: "dashboard_compare", compare: { to: "previousYear", measures: ["revenue"] } },
    ]);
    const result = (await response.json()) as { chart?: Record<string, unknown> };
    expect(result.chart).toMatchObject({
      compare: "previous-year",
      y: ["revenue", "revenue_previous"],
      previous: { revenue_previous: { of: "revenue", period: "previous year" } },
    });
    // Without a date range there is nothing to read back from: it runs as saved, and says so.
    ran.length = 0;
    const open = await call("POST", ["tiles", "query"], {
      tile: { ...trend, compare: "previous-period" },
      view: { filters: [] },
    });
    expect(ran).toHaveLength(1);
    expect(ran[0]!.query).not.toHaveProperty("calculations");
    expect(((await open.json()) as { notes: string[] }).notes).toEqual([
      "Not compared: set a date range to compare.",
    ]);
    // Off, the tile runs as saved and draws its own chart.
    const plain = await call("POST", ["tiles", "query"], { tile: trend, view: { filters: [] } });
    expect(ran[1]!.query).not.toHaveProperty("calculations");
    expect(await plain.json()).not.toHaveProperty("chart");
  });

  it("compares a number with the range before, as two runs", async () => {
    const context = setup();
    const ran: Record<string, unknown>[] = [];
    Object.assign(context.deps, {
      ...timedContract,
      runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
        ran.push(query);
        return { ok: true as const, rows: [{ revenue: ran.length === 1 ? 120 : 100 }] };
      },
    });
    const kpi = {
      ...tile("total", "orders", ["revenue"]),
      chart: { type: "kpi", y: ["revenue"] },
      compare: "previous-period",
    };
    const response = await context.call("POST", ["tiles", "query"], {
      tile: kpi,
      view: { filters: [], dateRange: { from: "2026-03-01", to: "2026-03-31" } },
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      rows: Record<string, unknown>[];
      chart?: Record<string, unknown>;
    };
    expect(ran).toHaveLength(2);
    expect(ran.every((query) => !query.calculations)).toBe(true);
    // The second run reads the 31 days before.
    expect(JSON.stringify(ran[1]!.filters)).toContain("2026-01-29");
    expect(result.rows).toEqual([{ revenue: 120, revenue_previous: 100 }]);
    expect(result.chart).toMatchObject({
      type: "kpi",
      previous: { revenue_previous: { of: "revenue", period: "previous period" } },
    });
    // With no date range there's nothing to compare with: one run, and a note.
    ran.length = 0;
    const open = await context.call("POST", ["tiles", "query"], {
      tile: kpi,
      view: { filters: [] },
    });
    expect(ran).toHaveLength(1);
    expect(((await open.json()) as { notes: string[] }).notes).toContain(
      "Not compared: set a date range to compare.",
    );
  });

  it("runs a tile Core won't compare as saved, and says so", async () => {
    const context = setup();
    const ran: Record<string, unknown>[] = [];
    Object.assign(context.deps, {
      ...timedContract,
      runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
        ran.push(query);
        return query.calculations
          ? {
              ok: false as const,
              status: 400,
              message: "revenue can't be shifted.",
              category: "input-invalid" as const,
            }
          : { ok: true as const, rows: [{ period: "2026-01-01", revenue: 1 }] };
      },
    });
    const response = await context.call("POST", ["tiles", "query"], {
      tile: {
        ...tile("trend", "orders", ["revenue"]),
        query: { measures: ["revenue"], by: "month" },
        chart: { type: "line", x: "period", y: ["revenue"] },
        compare: "previous-period",
      },
      view: { filters: [], dateRange: MARCH },
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { notes: string[]; chart?: unknown };
    expect(result.chart).toBeUndefined();
    expect(result.notes).toContain(
      "Not compared with the previous period: revenue can't be shifted.",
    );
    expect(ran.map((query) => Boolean(query.calculations))).toEqual([true, false]);
  });

  it("doesn't rerun a compared tile the gateway refused for access or limits", async () => {
    for (const [status, category] of [
      [429, "budget-exceeded"],
      [403, "forbidden"],
      [401, undefined],
    ] as const) {
      const context = setup();
      const ran: Record<string, unknown>[] = [];
      Object.assign(context.deps, {
        runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
          ran.push(query);
          return { ok: false as const, status, message: "No.", ...(category ? { category } : {}) };
        },
      });
      const response = await context.call("POST", ["tiles", "query"], {
        tile: {
          ...tile("trend", "orders", ["revenue"]),
          query: { measures: ["revenue"], by: "month" },
          chart: { type: "line", x: "period", y: ["revenue"] },
        },
        view: { filters: [], compare: "previous-period" },
      });
      expect(response.status).toBe(status);
      expect(ran).toHaveLength(1);
    }
  });

  it("passes a gateway refusal through", async () => {
    const context = setup();
    Object.assign(context.deps, {
      runQuery: () => async () => ({ ok: false, status: 429, message: "Slow down." }),
    });
    const response = await context.call("POST", [ID, "tiles", "t1", "query"], {});
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "Slow down." });
  });

  it("says when the gateway had no slot free, so the tile asks again", async () => {
    const context = setup();
    Object.assign(context.deps, {
      runQuery: () => async () => ({
        ok: false,
        status: 429,
        message: "Too many gateway requests. Try again shortly.",
        code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
        busy: true,
      }),
    });
    const response = await context.call("POST", [ID, "tiles", "t1", "query"], {});
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      error: "Too many gateway requests. Try again shortly.",
      code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
      busy: true,
    });
  });
});

describe("tile downloads on the server", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  });

  it("streams a saved tile's whole result as CSV, a page at a time, as the member", async () => {
    const context = setup();
    const pages: Record<string, unknown>[] = [];
    Object.assign(context.deps, {
      runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
        pages.push(query);
        const offset = Number(query.offset ?? 0);
        // 25,000 rows in all: two full pages and a short one.
        const count = Math.max(0, Math.min(Number(query.limit), 25_000 - offset));
        return {
          ok: true as const,
          rows: Array.from({ length: count }, (_, index) => ({ revenue: offset + index })),
        };
      },
    });
    const response = await context.call("POST", [ID, "tiles", "t1", "export"], {
      format: "csv",
      view: { filters: [] },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain('filename="t1.csv"');
    const lines = (await response.text()).trim().split("\r\n");
    expect(lines).toHaveLength(25_001);
    // `text()` drops the byte-order mark Excel reads.
    expect(lines[0]).toBe("revenue");
    expect(lines.at(-1)).toBe("24999");
    expect(pages.map((query) => [query.offset ?? 0, query.limit])).toEqual([
      [0, 10_000],
      [10_000, 10_000],
      [20_000, 10_000],
    ]);
  });

  it("answers a refusal of the first page as an error, not a broken file", async () => {
    const context = setup();
    Object.assign(context.deps, {
      runQuery: () => async () => ({ ok: false, status: 403, message: "Not yours." }),
    });
    const response = await context.call("POST", [ID, "tiles", "t1", "export"], {
      format: "xlsx",
      view: { filters: [] },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Not yours." });
  });

  it("downloads a tile Core won't compare as saved, as its own run shows it", async () => {
    const run = (category: string | undefined) => {
      const context = setup();
      const ran: Record<string, unknown>[] = [];
      Object.assign(context.deps, {
        ...timedContract,
        runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
          ran.push(query);
          return query.calculations
            ? { ok: false as const, status: 400, message: "Can't shift.", category }
            : { ok: true as const, rows: [{ period: "2026-01-01", revenue: 1 }] };
        },
      });
      const body = {
        format: "csv",
        tile: {
          ...tile("trend", "orders", ["revenue"]),
          query: { measures: ["revenue"], by: "month" },
          chart: { type: "line", x: "period", y: ["revenue"] },
          compare: "previous-period",
        },
        view: { filters: [], dateRange: MARCH },
      };
      return { response: context.call("POST", ["tiles", "export"], body), ran };
    };
    const refused = run("input-invalid");
    const response = await refused.response;
    expect(response.status).toBe(200);
    expect((await response.text()).trim().split("\r\n")[0]).toBe("Month,revenue");
    expect(refused.ran.map((query) => Boolean(query.calculations))).toEqual([true, false]);
    // Refused for something else, it is an error, not run again.
    const other = run(undefined);
    expect((await other.response).status).toBe(400);
    expect(other.ran).toHaveLength(1);
  });

  it("downloads a chat answer's query as a tile, and refuses an unknown format", async () => {
    const context = setup();
    Object.assign(context.deps, {
      runQuery: () => async () => ({ ok: true as const, rows: [{ revenue: 1 }] }),
    });
    const answer = { format: "xlsx", tile: tile("answer", "orders", ["revenue"]) };
    const response = await context.call("POST", ["tiles", "export"], answer);
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // A zip: "PK".
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]);
    expect(
      (await context.call("POST", ["tiles", "export"], { ...answer, format: "pdf" })).status,
    ).toBe(400);
  });

  it("downloads the same transformed rows the answer displays", async () => {
    const context = setup();
    const queries: Record<string, unknown>[] = [];
    Object.assign(context.deps, {
      runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
        queries.push(query);
        return { ok: true as const, rows: [{ revenue: 4 }] };
      },
    });
    const answer = {
      format: "csv",
      tile: {
        ...tile("answer", "orders", ["revenue"]),
        query: {
          measures: ["revenue"],
          transforms: [
            {
              op: "derive",
              name: "revenue_ratio",
              operator: "divide",
              left: "revenue",
              right: "revenue",
            },
          ],
        },
        chart: { type: "kpi", y: ["revenue_ratio"] },
      },
    };
    const response = await context.call("POST", ["tiles", "export"], answer);
    expect(response.status).toBe(200);
    expect((await response.text()).trim().split("\r\n")).toEqual(["revenue,revenue_ratio", "4,1"]);
    expect(queries).toEqual([{ measures: ["revenue"], limit: 10_000 }]);
  });

  it("downloads a compared number beside its value for the range before", async () => {
    const context = setup();
    const ran: Record<string, unknown>[] = [];
    Object.assign(context.deps, {
      ...timedContract,
      runQuery: () => async (_dataset: string, query: Record<string, unknown>) => {
        ran.push(query);
        return { ok: true as const, rows: [{ revenue: ran.length === 1 ? 120 : 100 }] };
      },
    });
    const kpi = {
      ...tile("total", "orders", ["revenue"]),
      chart: { type: "kpi", y: ["revenue"], labels: { revenue: "Revenue" } },
      compare: "previous-period",
    };
    const response = await context.call("POST", ["tiles", "export"], {
      format: "csv",
      tile: kpi,
      view: { filters: [], dateRange: { from: "2026-03-01", to: "2026-03-31" } },
    });
    expect(response.status).toBe(200);
    expect((await response.text()).trim().split("\r\n")).toEqual([
      "Revenue,Revenue (previous period)",
      "120,100",
    ]);
    expect(ran).toHaveLength(2);
    // With no range there is nothing to compare: the number alone, and the workbook says why.
    ran.length = 0;
    const open = await context.call("POST", ["tiles", "export"], { format: "xlsx", tile: kpi });
    const text = Buffer.from(await open.arrayBuffer()).toString("latin1");
    expect(text).toContain("Not compared: set a date range to compare.");
    expect(ran).toHaveLength(1);
    // A refused query is an error, not a file.
    Object.assign(context.deps, {
      runQuery: () => async () => ({ ok: false as const, status: 403, message: "Not yours." }),
    });
    const refused = await context.call("POST", ["tiles", "export"], { format: "csv", tile: kpi });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "Not yours." });
  });

  /** Downloads a workbook of a tile over a table with 50,000 rows; its small parts are stored as text. */
  async function workbook(query: Record<string, unknown>) {
    const context = setup();
    const limits: unknown[] = [];
    Object.assign(context.deps, {
      runQuery: () => async (_dataset: string, asked: Record<string, unknown>) => {
        limits.push(asked.limit);
        const rows = Array.from({ length: Number(asked.limit) }, (_, index) => ({
          revenue: index + 1,
        }));
        return { ok: true as const, rows, page: { limit: rows.length, offset: 0, hasMore: true } };
      },
    });
    const response = await context.call("POST", ["tiles", "export"], {
      format: "xlsx",
      tile: { ...tile("answer", "orders", ["revenue"]), query },
    });
    expect(response.status).toBe(200);
    return { text: Buffer.from(await response.arrayBuffer()).toString("latin1"), limits };
  }

  it("treats a tile's own limit as its whole result, not a cut-off one", async () => {
    const { text, limits } = await workbook({ measures: ["revenue"], limit: 10 });
    expect(limits).toEqual([10]);
    expect(text).not.toContain("The result has more");
    expect(text).not.toContain('name="About"');
  });

  it("stops at a tile's own limit when it is a whole number of pages", async () => {
    const { text, limits } = await workbook({ measures: ["revenue"], limit: 10_000 });
    expect(limits).toEqual([10_000]);
    expect(text).not.toContain('name="About"');
  });

  it("says in the workbook when a tile with calculations reached the row cap", async () => {
    const { text } = await workbook({
      measures: ["revenue"],
      transforms: [
        { op: "derive", name: "twice", operator: "add", left: "revenue", right: "revenue" },
      ],
    });
    expect(text).toContain("The first 10,000 rows; more matched.");
  });
});

describe("the tile result cache", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  });

  it("runs a tile once for viewers with the same data scope, until someone refreshes", async () => {
    const context = setup();
    const run = vi.fn(async () => ({ ok: true as const, rows: [{ revenue: 42 }] }));
    Object.assign(context.deps, {
      runQuery: () => run,
      tileCache: tileCache(memoryTileStore()),
    });
    const ask = (body: Record<string, unknown> = {}) =>
      context.call("POST", [ID, "tiles", "t1", "query"], { view: { filters: [] }, ...body });
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    // A filter the dataset can't take leaves the query as it was: the same result.
    await ask({ view: { filters: [{ filter: "region", operator: "eq", value: "EMEA" }] } });
    expect(run).toHaveBeenCalledTimes(1);
    // Refresh: anything kept before it runs again.
    await ask({ refreshedAt: Date.now() + 1000 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("follows the project's setting: 0 runs every tile fresh (Settings › Dashboards)", async () => {
    const context = setup();
    const run = vi.fn(async () => ({ ok: true as const, rows: [{ revenue: 42 }] }));
    Object.assign(context.deps, {
      runQuery: () => run,
      tileCache: tileCache(memoryTileStore()),
      readCacheSeconds: vi.fn(async () => 0),
    });
    const ask = () => context.call("POST", [ID, "tiles", "t1", "query"], { view: { filters: [] } });
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);
    expect(context.deps.readCacheSeconds).toHaveBeenCalled();
  });

  it("answers a cached tile while slow ones hold every slot the dashboard has", async () => {
    const context = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let slow = false;
    const run = vi.fn(async () => {
      if (slow) await gate;
      return { ok: true as const, rows: [{ revenue: 42 }] };
    });
    Object.assign(context.deps, {
      runQuery: () => run,
      tileCache: tileCache(memoryTileStore()),
    });
    const ask = (body: Record<string, unknown> = {}) =>
      context.call("POST", [ID, "tiles", "t1", "query"], { view: { filters: [] }, ...body });
    expect((await ask()).status).toBe(200);
    slow = true;
    const before = run.mock.calls.length;
    // Six other pages of it, each its own run, take the dashboard's six slots.
    const busy = Array.from({ length: 6 }, (_, index) =>
      ask({ page: { offset: index + 1, limit: 10 } }),
    );
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(before + 6));
    const queued = new Promise((resolve) => setTimeout(() => resolve("queued"), 200));
    expect(await Promise.race([ask().then((response) => response.status), queued])).toBe(200);
    release();
    await Promise.all(busy);
  });

  it("runs the same tile asked for twice at once only once", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const store = memoryTileStore();
    const cache = tileCache(store);
    const work = vi.fn(async () => {
      await gate;
      return { rows: [{ n: 1 }], notes: [] };
    });
    const both = Promise.all([cache.through("k", 0, work), cache.through("k", 0, work)]);
    release();
    const [first, second] = await both;
    expect(work).toHaveBeenCalledTimes(1);
    expect(first.result).toBe(second.result);
    expect(second.cached).toBe(true);
  });
});
