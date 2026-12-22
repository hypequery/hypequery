import { describe, expect, it, vi } from "vitest";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

import { handleAnalysesRequest } from "./handler";

const TARGET = projectProtocolTarget("acme-analytics");
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const OWNER = { projectId: "proj-1", tenantKey: "northwind", subject: "user-17" };
const DOCUMENT = {
  version: 1,
  title: "Carriers",
  tiles: [
    {
      id: "t1",
      title: "Shipments",
      dataset: "shipments",
      query: { measures: ["shipments"] },
      chart: { type: "kpi" },
    },
  ],
  filters: [],
};

function endUser(datasets = ["shipments"]) {
  return {
    ok: true as const,
    credential: { credentialId: "cred-1", projectId: "proj-1" },
    subject: "user-17",
    tenantId: "northwind",
    permissionSet: {
      datasets: Object.fromEntries(
        datasets.map((name) => [name, { dimensions: "*", measures: "*" }]),
      ),
    },
  };
}

function setup(overrides: Record<string, unknown> = {}) {
  const store = {
    MAX_ANALYSES_PER_OWNER: 200,
    countAnalyses: vi.fn(async () => 0),
    listAnalyses: vi.fn(async () => []),
    readAnalysis: vi.fn(async () => ({
      id: ID,
      title: "Carriers",
      document: DOCUMENT,
      revision: 2,
    })),
    createAnalysis: vi.fn(async (_owner, document) => ({
      id: ID,
      title: "Carriers",
      document,
      revision: 1,
    })),
    saveAnalysis: vi.fn(async (_o, _i, document) => ({
      id: ID,
      title: "Carriers",
      document,
      revision: 3,
    })),
    deleteAnalysis: vi.fn(async () => true),
    listAnalysisVersions: vi.fn(async () => [{ revision: 2 }, { revision: 1 }]),
    readAnalysisVersion: vi.fn(async () => ({ revision: 1, document: DOCUMENT })),
    readVisibleAnalysis: vi.fn(async () => ({
      id: ID,
      title: "Carriers",
      document: DOCUMENT,
      revision: 2,
      access: "owner",
    })),
    listSharedAnalyses: vi.fn(async () => []),
    setAnalysisShared: vi.fn(async () => ({ id: ID, sharedAt: new Date() })),
  };
  const limiter = { acquire: vi.fn(async () => ({ allowed: true as const, release: vi.fn() })) };
  const deps = {
    authenticate: vi.fn(async () => endUser()) as never,
    store: store as never,
    readContract: vi.fn(async () => ({
      deployment: {
        datasets: [
          {
            name: "shipments",
            endpoint: {},
            dimensions: [],
            measures: [{ name: "shipments" }],
            filters: [],
            relationships: [],
          },
        ],
      },
    })) as never,
    limiter: limiter as never,
    ...overrides,
  };
  const call = (method: string, path: string[] = [], body?: unknown) =>
    handleAnalysesRequest(
      new Request("https://acme.hypequery.app/embed/dashboards", {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      TARGET,
      path,
      deps,
    );
  return { call, store, limiter, deps };
}

describe("analyses API", () => {
  it("lists and reads only the end user's own analyses, with broken tiles", async () => {
    const { call, store } = setup();
    expect((await call("GET")).status).toBe(200);
    expect(store.listAnalyses).toHaveBeenCalledWith(OWNER);
    const response = await call("GET", [ID]);
    expect(store.readVisibleAnalysis).toHaveBeenCalledWith(OWNER, ID);
    expect((await response.json()).dashboard.brokenTiles).toEqual([]);
  });

  it("creates as the user, refusing datasets outside the permission set", async () => {
    const { call, store } = setup();
    expect((await call("POST", [], { document: DOCUMENT })).status).toBe(201);
    expect(store.createAnalysis).toHaveBeenCalledWith(
      OWNER,
      expect.objectContaining({ title: "Carriers" }),
      "user",
    );

    const outside = { ...DOCUMENT, tiles: [{ ...DOCUMENT.tiles[0], dataset: "invoices" }] };
    const refused = await call("POST", [], { document: outside });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.code).toBe("HQ_CLOUD_DASHBOARD_DATASET_UNAVAILABLE");
  });

  it("refuses a tile that joins into a dataset outside the permission set, like a missing one", async () => {
    const { call, store } = setup();
    for (const dimensions of [["customer.ssn"], ["customer.nope"], ["nobody.x"]]) {
      const document = {
        ...DOCUMENT,
        tiles: [{ ...DOCUMENT.tiles[0], query: { measures: ["shipments"], dimensions } }],
      };
      const response = await call("POST", [], { document });
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("HQ_CLOUD_DASHBOARD_DATASET_UNAVAILABLE");
    }
    expect(store.createAnalysis).not.toHaveBeenCalled();
  });

  it("caps how many analyses one end user keeps", async () => {
    const { call, store } = setup();
    store.countAnalyses.mockResolvedValueOnce(200);
    const response = await call("POST", [], { document: DOCUMENT });
    expect(response.status).toBe(409);
    expect(store.createAnalysis).not.toHaveBeenCalled();
  });

  it("saves with a revision guard and reports a conflicting save", async () => {
    const { call, store } = setup();
    expect((await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 2 })).status).toBe(200);
    expect(store.saveAnalysis).toHaveBeenCalledWith(OWNER, ID, expect.anything(), 2, "user");
    store.saveAnalysis.mockResolvedValueOnce("stale" as never);
    expect((await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 1 })).status).toBe(409);
    expect((await call("PUT", [ID], { document: DOCUMENT })).status).toBe(400);
  });

  it("serves the version history", async () => {
    const { call, store } = setup();
    expect((await call("GET", [ID, "versions"])).status).toBe(200);
    expect((await call("GET", [ID, "versions", "1"])).status).toBe(200);
    expect(store.readAnalysisVersion).toHaveBeenCalledWith(OWNER, ID, 1);
    expect((await call("GET", [ID, "versions", "zero"])).status).toBe(404);
    expect((await call("GET", [ID, "elsewhere"])).status).toBe(404);
  });

  it("answers 404 for a malformed or someone else's id", async () => {
    const { call, store } = setup();
    expect((await call("GET", ["not-a-uuid"])).status).toBe(404);
    store.readVisibleAnalysis.mockResolvedValueOnce(null as never);
    expect((await call("GET", [ID])).status).toBe(404);
    store.deleteAnalysis.mockResolvedValueOnce(false);
    expect((await call("DELETE", [ID])).status).toBe(404);
  });

  it("rate-limits writes on the end user's bucket, not reads", async () => {
    const { call, limiter } = setup();
    await call("GET");
    expect(limiter.acquire).not.toHaveBeenCalled();
    limiter.acquire.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 3 } as never);
    const response = await call("DELETE", [ID]);
    expect(response.status).toBe(429);
    expect(limiter.acquire).toHaveBeenCalledWith({
      projectId: "proj-1",
      identity: "embed:proj-1:cred-1:user-17",
      fallbackIdentity: "credential:proj-1:cred-1",
    });
  });

  it("refuses requests without a valid end-user token", async () => {
    const { call } = setup({
      authenticate: async () => ({ ok: false, reason: "unauthenticated" }),
    });
    expect((await call("GET")).status).toBe(401);
  });

  it("marks every tile unavailable when nothing is published", async () => {
    const { call } = setup({ readContract: async () => undefined });
    expect((await (await call("GET", [ID])).json()).dashboard.brokenTiles).toEqual([
      { tileId: "t1", reason: "dataset-unavailable", missing: [] },
    ]);
  });

  describe("sharing", () => {
    it("lists what others shared in the tenant", async () => {
      const { deps, store } = setup();
      const response = await handleAnalysesRequest(
        new Request("https://acme.hypequery.app/embed/dashboards?scope=shared"),
        TARGET,
        [],
        deps,
      );
      expect(response.status).toBe(200);
      expect(store.listSharedAnalyses).toHaveBeenCalledWith(OWNER);
    });

    it("lets a viewer open a shared analysis only when their permission set covers it", async () => {
      const { call, store } = setup();
      store.readVisibleAnalysis.mockResolvedValue({
        id: ID,
        title: "Carriers",
        document: { ...DOCUMENT, tiles: [{ ...DOCUMENT.tiles[0], dataset: "invoices" }] },
        revision: 2,
        access: "viewer",
      } as never);
      const response = await call("GET", [ID]);
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe("HQ_CLOUD_DASHBOARD_NO_ACCESS");
      store.readVisibleAnalysis.mockResolvedValue({
        id: ID,
        title: "Carriers",
        document: DOCUMENT,
        revision: 2,
        access: "viewer",
      } as never);
      const allowed = await call("GET", [ID]);
      expect(allowed.status).toBe(200);
      expect((await allowed.json()).dashboard.access).toBe("viewer");
    });

    it("shares and stops sharing as the owner only", async () => {
      const { call, store } = setup();
      expect((await call("POST", [ID, "share"])).status).toBe(200);
      expect(store.setAnalysisShared).toHaveBeenCalledWith(OWNER, ID, true);
      expect((await call("DELETE", [ID, "share"])).status).toBe(200);
      expect(store.setAnalysisShared).toHaveBeenLastCalledWith(OWNER, ID, false);
      store.setAnalysisShared.mockResolvedValueOnce(null as never);
      expect((await call("POST", [ID, "share"])).status).toBe(404);
    });

    it("duplicates a visible analysis into the viewer's own library", async () => {
      const { call, store } = setup();
      store.readVisibleAnalysis.mockResolvedValueOnce({
        id: ID,
        title: "Carriers",
        document: DOCUMENT,
        revision: 2,
        access: "viewer",
      } as never);
      const response = await call("POST", [ID, "duplicate"]);
      expect(response.status).toBe(201);
      expect(store.createAnalysis).toHaveBeenCalledWith(
        OWNER,
        expect.objectContaining({ title: "Copy of Carriers" }),
        "user",
      );
    });
  });

  describe("what a viewer may open", () => {
    const viewing = (document: unknown) =>
      ({ id: ID, title: "Carriers", document, revision: 2, access: "viewer" }) as never;
    const contract = {
      deployment: {
        datasets: [
          {
            name: "shipments",
            endpoint: {},
            dimensions: [{ name: "region" }, { name: "band" }],
            measures: [{ name: "shipments" }],
            filters: [{ name: "band_filter", field: "band" }],
            relationships: [],
          },
        ],
      },
    };
    /** Sees shipments, but not the `band` dimension or the filter on it. */
    const narrowUser = {
      ...endUser(),
      permissionSet: {
        datasets: { shipments: { dimensions: ["region"], measures: ["shipments"] } },
      },
    };
    const narrow = () =>
      setup({
        authenticate: vi.fn(async () => narrowUser),
        readContract: vi.fn(async () => contract),
      });
    const tileWith = (query: unknown) => ({
      ...DOCUMENT,
      tiles: [{ ...DOCUMENT.tiles[0], query }],
    });

    it("refuses a tile on a field their permission set hides", async () => {
      const { call, store } = narrow();
      store.readVisibleAnalysis.mockResolvedValue(viewing(tileWith({ dimensions: ["band"] })));
      expect((await call("GET", [ID])).status).toBe(403);
      store.readVisibleAnalysis.mockResolvedValue(viewing(tileWith({ dimensions: ["region"] })));
      expect((await call("GET", [ID])).status).toBe(200);
    });

    it("refuses a shared filter on a field their permission set hides", async () => {
      const { call, store } = narrow();
      store.readVisibleAnalysis.mockResolvedValue(
        viewing({
          ...DOCUMENT,
          filters: [{ filter: "band_filter", operator: "eq", value: "executive" }],
        }),
      );
      const response = await call("GET", [ID]);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("executive");
    });

    it("shows drift as broken tiles, not as no access", async () => {
      const { call, store } = narrow();
      store.readVisibleAnalysis.mockResolvedValue(viewing(tileWith({ measures: ["removed"] })));
      const response = await call("GET", [ID]);
      expect(response.status).toBe(200);
      expect((await response.json()).dashboard.brokenTiles).toHaveLength(1);
      const unpublished = setup({ readContract: vi.fn(async () => undefined) });
      unpublished.store.readVisibleAnalysis.mockResolvedValue(viewing(DOCUMENT));
      expect((await unpublished.call("GET", [ID])).status).toBe(200);
    });

    it("lists only the shared analyses they may open", async () => {
      const { deps, store } = narrow();
      store.listSharedAnalyses.mockResolvedValue([
        { id: "a", title: "Mine", mine: true, document: tileWith({ dimensions: ["band"] }) },
        { id: "b", title: "Regions", mine: false, document: tileWith({ dimensions: ["region"] }) },
        { id: "c", title: "Exec comp", mine: false, document: tileWith({ dimensions: ["band"] }) },
      ] as never);
      const response = await handleAnalysesRequest(
        new Request("https://acme.hypequery.app/embed/dashboards?scope=shared"),
        TARGET,
        [],
        deps,
      );
      const body = await response.json();
      expect(body.dashboards.map((analysis: { id: string }) => analysis.id)).toEqual(["a", "b"]);
      expect(body.dashboards[1]).toMatchObject({ tileCount: 1 });
      expect(JSON.stringify(body)).not.toContain("document");
    });

    it("keeps versions, edits, deletes and sharing with the owner", async () => {
      const { call, store } = setup();
      store.listAnalysisVersions.mockResolvedValueOnce([] as never);
      expect((await call("GET", [ID, "versions"])).status).toBe(404);
      store.readAnalysisVersion.mockResolvedValueOnce(null as never);
      expect((await call("GET", [ID, "versions", "1"])).status).toBe(404);
      store.saveAnalysis.mockResolvedValueOnce(null as never);
      expect((await call("PUT", [ID], { document: DOCUMENT, expectedRevision: 2 })).status).toBe(
        404,
      );
      store.deleteAnalysis.mockResolvedValueOnce(false);
      expect((await call("DELETE", [ID])).status).toBe(404);
      store.setAnalysisShared.mockResolvedValueOnce(null as never);
      expect((await call("DELETE", [ID, "share"])).status).toBe(404);
      for (const fn of [
        store.listAnalysisVersions,
        store.readAnalysisVersion,
        store.saveAnalysis,
        store.deleteAnalysis,
        store.setAnalysisShared,
      ]) {
        expect(
          fn.mock.calls.every(
            (args: unknown[]) =>
              args[0] === OWNER || JSON.stringify(args[0]) === JSON.stringify(OWNER),
          ),
        ).toBe(true);
      }
    });
  });

  describe("duplicate", () => {
    it("applies the create checks even to the owner's own analysis", async () => {
      const { call, store } = setup({ authenticate: vi.fn(async () => endUser(["invoices"])) });
      store.readVisibleAnalysis.mockResolvedValueOnce({
        id: ID,
        title: "Carriers",
        document: DOCUMENT,
        revision: 2,
        access: "owner",
      } as never);
      expect((await call("POST", [ID, "duplicate"])).status).toBe(400);
      const unpublished = setup({ readContract: vi.fn(async () => undefined) });
      expect((await unpublished.call("POST", [ID, "duplicate"])).status).toBe(400);
      expect(store.createAnalysis).not.toHaveBeenCalled();
      expect(unpublished.store.createAnalysis).not.toHaveBeenCalled();
    });

    it("respects the per-user cap and takes a rate-limit permit", async () => {
      const { call, store, limiter } = setup();
      store.countAnalyses.mockResolvedValueOnce(200);
      expect((await call("POST", [ID, "duplicate"])).status).toBe(409);
      expect((await call("POST", [ID, "share"])).status).toBe(200);
      expect(limiter.acquire).toHaveBeenCalledTimes(2);
      expect(store.createAnalysis).not.toHaveBeenCalled();
    });

    it("answers a conflict, not a crash, for a source that can't be copied as it is", async () => {
      const { call, store } = setup();
      store.readVisibleAnalysis.mockResolvedValueOnce({
        id: ID,
        title: "Carriers",
        document: { ...DOCUMENT, tiles: [{ ...DOCUMENT.tiles[0], chart: { type: "radar" } }] },
        revision: 2,
        access: "owner",
      } as never);
      expect((await call("POST", [ID, "duplicate"])).status).toBe(409);
    });
  });
});
