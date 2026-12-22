import { describe, expect, it, vi } from "vitest";
import type { RuntimeQuery } from "@/lib/dashboards/tile-runner";
import { runMemoryQuery, type MemoryDataset } from "@/lib/dashboards/memory-dataset.fixture";
import { comparisonFilter } from "@/lib/analyses/filters";
import { memoryTileStore, tileCache, type TileCache } from "@/lib/dashboards/tile-cache";
import { handleEmbedTileRequest, type EmbedTileRoute } from "./tile-handler";

// A refusal is recorded in the project's request log; not under test here.
vi.mock("@/lib/request-logs/access-refusal-recorder", () => ({
  recordAccessRefusal: vi.fn(),
  refusalPath: () => "/embed",
}));

const dimension = (name: string, type = "string") => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});
const measure = (name: string, aggregation: string, field?: string) => ({
  name,
  aggregation,
  ...(field ? { field } : {}),
  filters: [],
});
const deployment = {
  datasets: [
    {
      name: "orders",
      endpoint: { path: "/api/orders" },
      timeField: "day",
      dimensions: [
        dimension("region"),
        dimension("plan"),
        dimension("day", "timestamp"),
        dimension("secret_note"),
      ],
      measures: [
        measure("revenue", "sum", "revenue"),
        measure("orders", "count"),
        measure("margin", "sum", "margin"),
      ],
      filters: [
        { name: "region", field: "region", operators: ["eq", "in", "notIn"] },
        { name: "ordered_at", field: "day", operators: ["gte", "lt"] },
        { name: "secret", field: "secret_note", operators: ["eq"] },
      ],
      relationships: [],
    },
    {
      name: "invoices",
      endpoint: { path: "/api/invoices" },
      dimensions: [dimension("status")],
      measures: [measure("invoices", "count")],
      filters: [],
      relationships: [],
    },
  ],
};

// The authorized projection and the agent-safe catalog are Core's, tested there; the
// permission set's narrowing (`embedChatCatalog`) runs for real against this contract.
vi.mock("@hypequery/deployment", () => ({
  projectAuthorizedDeploymentContract: vi.fn(() => ({
    contract: {},
    queryable: ["orders", "invoices"],
  })),
}));
vi.mock("@hypequery/datasets", () => ({
  projectAgentSafeCatalog: vi.fn(() => ({
    datasets: deployment.datasets.map((dataset) => ({
      name: dataset.name,
      timeDimension: dataset.timeField ?? null,
      dimensions: dataset.dimensions.map(({ name, type, filterable, groupable }) => ({
        name,
        type,
        filterable,
        groupable,
      })),
      measures: dataset.measures.map(({ name }) => ({ name })),
      filters: dataset.filters.map(({ name, operators }) => ({ name, type: "string", operators })),
      relationships: [],
    })),
  })),
}));

const TARGET = { project: "acme-analytics", environment: "production" };
const ANALYSIS = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const PERMISSION = {
  orders: { dimensions: ["region", "plan", "day"], measures: ["revenue", "orders"] },
};

const REGIONS = ["AMER", "EMEA", "APAC"];
const memory: MemoryDataset = {
  rows: Array.from({ length: 30 }, (_, index) => ({
    region: REGIONS[index % 3],
    plan: index % 2 ? "team" : "free",
    day: new Date(Date.UTC(2024, 0, 1 + index)).toISOString(),
    revenue: 10 + index,
  })),
  measures: { revenue: { kind: "sum", field: "revenue" }, orders: { kind: "count" } },
  filters: { region: "region", plan: "plan", ordered_at: "day" },
  time: "day",
};

const byRegion = {
  id: "t1",
  title: "Revenue by region",
  dataset: "orders",
  query: { dimensions: ["region"], measures: ["revenue"] },
  chart: { type: "bar", x: "region", y: ["revenue"] },
};

type Stored = {
  id: string;
  projectId: string;
  tenantKey: string;
  ownerSubject: string;
  sharedAt: Date | null;
  document: unknown;
};

/** The store's tenant rule, as `readVisibleAnalysis` applies it in SQL. */
function memoryStore(analyses: readonly Stored[]) {
  return {
    readVisibleAnalysis: vi.fn(
      async (viewer: { projectId: string; tenantKey: string; subject: string }, id: string) => {
        const found = analyses.find(
          (analysis) =>
            analysis.id === id &&
            analysis.projectId === viewer.projectId &&
            analysis.tenantKey === viewer.tenantKey &&
            (analysis.ownerSubject === viewer.subject || analysis.sharedAt !== null),
        );
        if (!found) return null;
        return {
          id: found.id,
          title: "Analysis",
          document: found.document,
          revision: 1,
          sharedAt: found.sharedAt,
          createdAt: new Date(),
          updatedAt: new Date(),
          access: found.ownerSubject === viewer.subject ? "owner" : "viewer",
        };
      },
    ),
  };
}

const documentOf = (tiles: readonly unknown[]) => ({
  version: 1,
  title: "Regions",
  tiles,
  filters: [],
});

function endUser(
  tenantId = "northwind",
  subject = "user-17",
  permission: Record<string, unknown> = PERMISSION,
) {
  return {
    ok: true,
    credential: { credentialId: "cred-1", projectId: "proj-1" },
    principal: { subject, roles: [], scopes: [] },
    subject,
    tenantId,
    permissionSet: { id: "ps-1", datasets: permission },
  } as never;
}

function call(
  route: EmbedTileRoute,
  body: unknown,
  options: {
    user?: unknown;
    analyses?: readonly Stored[];
    gateway?: (query: RuntimeQuery, signal?: AbortSignal) => Response | Promise<Response>;
    tileCache?: TileCache;
    /** The viewer's request's: they closed the page. */
    signal?: AbortSignal;
  } = {},
) {
  const queries: RuntimeQuery[] = [];
  const runQuery = vi.fn(
    async (
      _request: Request,
      _target: unknown,
      _path: string,
      query: unknown,
      signal?: AbortSignal,
    ) => {
      queries.push(query as RuntimeQuery);
      if (options.gateway) return options.gateway(query as RuntimeQuery, signal);
      const outcome = runMemoryQuery(memory, query as RuntimeQuery);
      return outcome.ok
        ? Response.json({ data: outcome.rows, meta: { pagination: outcome.page } })
        : Response.json({ error: { message: outcome.message } }, { status: outcome.status });
    },
  );
  const store = memoryStore(
    options.analyses ?? [
      {
        id: ANALYSIS,
        projectId: "proj-1",
        tenantKey: "northwind",
        ownerSubject: "user-17",
        sharedAt: null,
        document: documentOf([byRegion]),
      },
    ],
  );
  const response = handleEmbedTileRequest(
    new Request("https://acme.hypequery.app/embed/tiles/query", {
      method: "POST",
      headers: { authorization: "Bearer hqemb_v1_token" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...(options.signal ? { signal: options.signal } : {}),
    }),
    TARGET,
    route,
    {
      authenticate: async () => (options.user ?? endUser()) as never,
      readContract: async () => ({ deployment }) as never,
      store: store as never,
      runQuery: runQuery as never,
      now: () => new Date("2024-02-01T00:00:00Z"),
      tileCache: options.tileCache ?? null,
      readCacheSeconds: async () => null,
    },
  );
  return { response, runQuery, queries, store };
}

const saved = (tileId = "t1"): EmbedTileRoute => ({
  kind: "saved",
  dashboardId: ANALYSIS,
  tileId,
});
const draft: EmbedTileRoute = { kind: "draft" };

async function errorOf(response: Promise<Response>) {
  const settled = await response;
  return { status: settled.status, ...((await settled.json()) as { error: unknown }) };
}

const DATASET_NOT_FOUND = {
  status: 404,
  error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "No dataset is published with that name." },
};
const DASHBOARD_NOT_FOUND = {
  status: 404,
  error: { code: "HQ_CLOUD_DASHBOARD_NOT_FOUND", message: "Dashboard not found." },
};

describe("saved analysis tile run on the server", () => {
  it("runs the owner's tile through the gateway as the end user, uncached", async () => {
    const { response, runQuery, store } = call(saved(), {});
    const settled = await response;
    expect(settled.status).toBe(200);
    expect(settled.headers.get("cache-control")).toBe("no-store");
    const result = await settled.json();
    expect(result.rows.map((row: { region: string }) => row.region).sort()).toEqual(REGIONS.sort());
    expect(result.notes).toEqual([]);
    expect(store.readVisibleAnalysis).toHaveBeenCalledWith(
      { projectId: "proj-1", tenantKey: "northwind", subject: "user-17" },
      ANALYSIS,
    );
    // The end user's own token goes with every query, so the gateway applies their tenant.
    for (const [request, target, path] of runQuery.mock.calls) {
      expect(request.headers.get("authorization")).toBe("Bearer hqemb_v1_token");
      expect(target).toEqual({ project: "acme-analytics", environment: "production" });
      expect(path).toBe("/api/orders");
    }
    expect(runQuery).toHaveBeenCalled();
  });

  it("caches a tile for the same end user only", async () => {
    const cache = tileCache(memoryTileStore());
    const first = call(saved(), {}, { tileCache: cache });
    expect((await first.response).status).toBe(200);
    expect(first.runQuery).toHaveBeenCalled();
    const again = call(saved(), {}, { tileCache: cache });
    expect((await again.response).status).toBe(200);
    expect(again.runQuery).not.toHaveBeenCalled();
    // Another user in the same tenant, with the analysis shared, never reads the first one's rows.
    const shared = [
      {
        id: ANALYSIS,
        projectId: "proj-1",
        tenantKey: "northwind",
        ownerSubject: "user-17",
        sharedAt: new Date("2024-01-01T00:00:00Z"),
        document: documentOf([byRegion]),
      },
    ];
    const other = call(
      saved(),
      {},
      { tileCache: cache, user: endUser("northwind", "user-99"), analyses: shared as never },
    );
    expect((await other.response).status).toBe(200);
    expect(other.runQuery).toHaveBeenCalled();
  });

  // Security assessment 2026-12: the key left out the token's constraints, so
  // the same subject with a narrower constraint (another workspace, or after a
  // role change) was served the wider token's cached rows.
  it("never serves a cached tile across different token constraints", async () => {
    const withConstraints = (constraints: readonly unknown[]) =>
      ({ ...(endUser() as object), constraints }) as never;
    const cache = tileCache(memoryTileStore());
    const wide = call(
      saved(),
      {},
      {
        tileCache: cache,
        user: withConstraints([{ field: "region", operator: "eq", value: "EMEA" }]),
      },
    );
    expect((await wide.response).status).toBe(200);
    const narrow = call(
      saved(),
      {},
      {
        tileCache: cache,
        user: withConstraints([{ field: "region", operator: "eq", value: "APAC" }]),
      },
    );
    expect((await narrow.response).status).toBe(200);
    expect(narrow.runQuery).toHaveBeenCalled();
    // The same constraints again still hit.
    const repeat = call(
      saved(),
      {},
      {
        tileCache: cache,
        user: withConstraints([{ field: "region", operator: "eq", value: "APAC" }]),
      },
    );
    expect((await repeat.response).status).toBe(200);
    expect(repeat.runQuery).not.toHaveBeenCalled();
  });

  it("keeps a tenant's private analysis from another tenant and from other users", async () => {
    for (const user of [endUser("contoso", "user-17"), endUser("northwind", "user-99")]) {
      const { response, runQuery } = call(saved(), {}, { user });
      expect(await errorOf(response)).toEqual(DASHBOARD_NOT_FOUND);
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("runs a tenant-shared analysis for another user in the tenant only", async () => {
    const analyses = [
      {
        id: ANALYSIS,
        projectId: "proj-1",
        tenantKey: "northwind",
        ownerSubject: "user-17",
        sharedAt: new Date(),
        document: documentOf([byRegion]),
      },
    ];
    expect(
      (await call(saved(), {}, { analyses, user: endUser("northwind", "user-99") }).response)
        .status,
    ).toBe(200);
    const outside = call(saved(), {}, { analyses, user: endUser("contoso", "user-99") });
    expect(await errorOf(outside.response)).toEqual(DASHBOARD_NOT_FOUND);
    expect(outside.runQuery).not.toHaveBeenCalled();
  });

  it("refuses a shared analysis that shows the viewer a hidden field", async () => {
    const analyses = [
      {
        id: ANALYSIS,
        projectId: "proj-1",
        tenantKey: "northwind",
        ownerSubject: "user-17",
        sharedAt: new Date(),
        document: documentOf([
          { ...byRegion, query: { dimensions: ["region"], measures: ["revenue", "margin"] } },
        ]),
      },
    ];
    const { response, runQuery } = call(
      saved(),
      {},
      { analyses, user: endUser("northwind", "user-99") },
    );
    expect((await response).status).toBe(403);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("answers an unknown tile or analysis like a missing analysis", async () => {
    expect(await errorOf(call(saved("nope"), {}).response)).toEqual(DASHBOARD_NOT_FOUND);
    expect(
      await errorOf(call({ kind: "saved", dashboardId: "not-a-uuid", tileId: "t1" }, {}).response),
    ).toEqual(DASHBOARD_NOT_FOUND);
  });

  it("refuses a tile sent in the body: only the stored tile runs", async () => {
    const { response, runQuery } = call(saved(), {
      tile: { ...byRegion, dataset: "invoices", query: { measures: ["invoices"] } },
    });
    expect((await response).status).toBe(400);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("answers a stored tile outside the permission set exactly like a missing dataset", async () => {
    for (const dataset of ["invoices", "nothing"]) {
      const analyses = [
        {
          id: ANALYSIS,
          projectId: "proj-1",
          tenantKey: "northwind",
          ownerSubject: "user-17",
          sharedAt: null,
          // The owner's own tile, saved before the permission set narrowed.
          document: documentOf([{ ...byRegion, dataset, query: { measures: ["invoices"] } }]),
        },
      ];
      const { response, runQuery } = call(saved(), {}, { analyses });
      expect(await errorOf(response)).toEqual(DATASET_NOT_FOUND);
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("refuses without an end-user token", async () => {
    const { response, runQuery } = call(
      saved(),
      {},
      { user: { ok: false, reason: "unauthenticated" } },
    );
    expect((await response).status).toBe(401);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("passes the gateway's refusal through, e.g. its rate limit", async () => {
    const { response } = call(
      saved(),
      {},
      {
        gateway: () =>
          Response.json(
            { error: { code: "HQ_CLOUD_GATEWAY_RATE_LIMITED", message: "Too many requests." } },
            { status: 429, headers: { "Retry-After": "7" } },
          ),
      },
    );
    const settled = await response;
    expect(settled.status).toBe(429);
    expect(settled.headers.get("retry-after")).toBe("7");
    expect((await settled.json()).error.code).toBe("HQ_CLOUD_GATEWAY_RATE_LIMITED");
  });

  it("says when the gateway refused for want of a free slot, so the tile asks again", async () => {
    const { response } = call(
      saved(),
      {},
      {
        gateway: () =>
          Response.json(
            {
              error: { code: "HQ_CLOUD_GATEWAY_RATE_LIMITED", message: "Busy.", busy: true },
            },
            { status: 429, headers: { "Retry-After": "1" } },
          ),
      },
    );
    const settled = await response;
    expect(settled.status).toBe(429);
    expect(settled.headers.get("retry-after")).toBe("1");
    expect((await settled.json()).error).toEqual({
      code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
      message: "Busy.",
      busy: true,
    });
  });

  it("stops a tile's queries when the viewer leaves, unless another view waits on them", async () => {
    const cache = tileCache(memoryTileStore());
    const signals: AbortSignal[] = [];
    /** A query that runs until it is aborted. */
    const gateway = (_query: RuntimeQuery, signal?: AbortSignal) =>
      new Promise<Response>((_resolve, reject) => {
        signals.push(signal!);
        signal!.addEventListener("abort", () => reject(signal!.reason as Error), { once: true });
      });
    const [first, second] = [new AbortController(), new AbortController()];
    const one = call(saved(), {}, { tileCache: cache, gateway, signal: first.signal });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const two = call(saved(), {}, { tileCache: cache, gateway, signal: second.signal });
    // Long enough for the second view to join the run.
    await new Promise((resolve) => setTimeout(resolve, 20));

    first.abort();
    expect((await one.response).status).toBe(499);
    expect(signals[0]!.aborted).toBe(false);

    second.abort();
    expect((await two.response).status).toBe(499);
    expect(signals[0]!.aborted).toBe(true);
    expect(two.runQuery).not.toHaveBeenCalled();
  });

  it("tells every view that shared a refused run why, and whether to ask again", async () => {
    const cache = tileCache(memoryTileStore());
    let refuse!: () => void;
    const gateway = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          refuse = () =>
            resolve(
              Response.json(
                { error: { code: "HQ_CLOUD_GATEWAY_RATE_LIMITED", message: "Busy.", busy: true } },
                { status: 429, headers: { "Retry-After": "1" } },
              ),
            );
        }),
    );
    const one = call(saved(), {}, { tileCache: cache, gateway });
    await vi.waitFor(() => expect(gateway).toHaveBeenCalledTimes(1));
    const two = call(saved(), {}, { tileCache: cache, gateway });
    await new Promise((resolve) => setTimeout(resolve, 20));
    refuse();

    for (const response of [await one.response, await two.response]) {
      expect(response.status).toBe(429);
      expect((await response.json()).error).toMatchObject({
        code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
        busy: true,
      });
    }
    expect(gateway).toHaveBeenCalledTimes(1);
  });
});

describe("draft tile run on the server", () => {
  it("runs a draft tile, a table paged by the server", async () => {
    const tile = {
      ...byRegion,
      query: { dimensions: ["region", "plan"], measures: ["revenue"] },
      chart: { type: "table" },
    };
    const { response, queries } = call(draft, { tile, page: { offset: 0, limit: 2 } });
    const settled = await response;
    expect(settled.status).toBe(200);
    const result = await settled.json();
    expect(result.rows).toHaveLength(2);
    expect(result.page).toEqual({ offset: 0, limit: 2, hasMore: true });
    expect(queries[0]).toMatchObject({ limit: 3, offset: 0 });
  });

  it("answers a dataset outside the permission set like a missing one", async () => {
    for (const dataset of ["invoices", "nothing"]) {
      const { response, runQuery } = call(draft, {
        tile: { ...byRegion, dataset, query: { measures: ["invoices"] }, chart: { type: "kpi" } },
      });
      expect(await errorOf(response)).toEqual(DATASET_NOT_FOUND);
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("refuses a hidden field like a missing one, before running anything", async () => {
    for (const measures of [["margin"], ["nothing"]]) {
      const { response, runQuery } = call(draft, {
        tile: { ...byRegion, query: { dimensions: ["region"], measures } },
      });
      expect((await response).status).toBe(400);
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("refuses invalid bodies", async () => {
    for (const body of [
      "not json",
      {},
      { tile: byRegion, page: { offset: 0, limit: 500 } },
      { tile: { ...byRegion, query: { sql: "SELECT 1" } } },
      { tile: byRegion, extra: true },
    ]) {
      const { response, runQuery } = call(draft, body);
      expect((await response).status).toBe(400);
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("refuses a page filter the end user's catalog doesn't declare", async () => {
    for (const name of ["nothing", "secret"]) {
      const { response, runQuery } = call(draft, {
        tile: byRegion,
        pageFilters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name },
            right: { kind: "literal", value: "x" },
          },
        ],
      });
      expect(await errorOf(response)).toEqual({
        status: 400,
        error: {
          code: "HQ_CLOUD_EMBED_PAGE_FILTER_INVALID",
          message: "A page filter isn't one this embed offers.",
        },
      });
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("narrows every query by the page's filters, on top of the tile's own", async () => {
    const tile = {
      ...byRegion,
      query: {
        dimensions: ["region"],
        measures: ["revenue"],
        filters: [comparisonFilter("region", "in", ["EMEA", "AMER"])],
      },
    };
    const page = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    };
    const { response, queries } = call(draft, { tile, pageFilters: [page] });
    const result = await (await response).json();
    expect(result.rows.map((row: { region: string }) => row.region)).toEqual(["EMEA"]);
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query.filters).toContainEqual(page);
      expect(query.filters).toContainEqual(tile.query.filters[0]);
    }
  });

  it("leaves out a view filter on a field the permission set hides", async () => {
    const { response, queries } = call(draft, {
      tile: byRegion,
      view: { filters: [{ filter: "secret", operator: "eq", value: "x" }] },
    });
    expect((await response).status).toBe(200);
    expect(JSON.stringify(queries)).not.toContain("secret");
  });
});
