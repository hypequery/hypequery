import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { z } from "zod";
import {
  analysisDocumentSchema,
  MAX_ANALYSIS_BYTES,
  type AnalysisDocument,
  type AnalysisTile,
  type ChartDisplay,
} from "@/lib/analyses/document";
import { MAX_REQUESTED_TIMEOUT_MS } from "@hypequery-app/execution-contract";
import { memberRunQuery } from "@/lib/analyses/member-query";
import { readJsonBody } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { tenantScopedDatasets, tenantScopedMessage, type ReadActiveContract } from "./live-state";
import {
  dashboardAsViewed,
  isClosedTile,
  NO_ACCESS_TILE,
  openTilesOnly,
  type ViewerRelease,
} from "./limited-tiles";
import { memberContract } from "@/lib/dataset-access/member";
import type * as Store from "./store";
import type * as TagStore from "./tag-store";
import { MAX_TAGS_PER_DASHBOARD } from "./tags";
import type { TileRunBody } from "./tile-endpoint";
import type { TileCache } from "./tile-cache";
import type { TileRunQuery } from "./tile-runner";
import type { TileCompileQuery } from "./tile-sql";
import { dashboardThemeInputSchema } from "./theme";
import type * as ThemeStore from "./theme-store";

const noStore = { "Cache-Control": "no-store" };
const idSchema = z.string().uuid();
const authorSchema = z.enum(["user", "assistant"]).default("user");
const createSchema = z.object({ document: analysisDocumentSchema, author: authorSchema }).strict();
const saveSchema = z
  .object({
    document: analysisDocumentSchema,
    expectedRevision: z.number().int().min(1),
    author: authorSchema,
  })
  .strict();
const themeSaveSchema = z
  .object({ theme: dashboardThemeInputSchema, expectedRevision: z.number().int().min(0) })
  .strict();
const restoreSchema = z
  .object({ revision: z.number().int().min(1), expectedRevision: z.number().int().min(1) })
  .strict();

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: noStore });
}
const notFound = () => json({ error: "Dashboard not found." }, 404);
const tagSchema = z.object({ tagId: idSchema }).strict();
const LIMITED_TAG =
  "This tag limits who can see the dashboard. Only an Owner or Admin can take it off.";
const NOT_YOURS = "Only its owner can change this dashboard. Duplicate it to get your own copy.";

/** Who is asking, and for which project. */
export type DashboardCaller = {
  readonly userId: string;
  readonly role: string;
  readonly scope: Store.DashboardScope;
  readonly target: ProtocolDeploymentReleaseTarget;
};

export interface DashboardsDependencies {
  readonly authorize: (request: Request) => Promise<DashboardCaller | null>;
  readonly store?: typeof Store;
  readonly themeStore?: typeof ThemeStore;
  readonly tagStore?: Pick<typeof TagStore, "addDashboardTag" | "removeDashboardTag">;
  readonly readContract?: ReadActiveContract;
  /** Everything a dashboard renders with; `loadDashboardView` by default. */
  readonly loadView?: (typeof import("./view"))["loadDashboardView"];
  /** The tile editor's fields outside a dashboard; `loadDashboardFields` by default. */
  readonly loadFields?: (typeof import("./view"))["loadDashboardFields"];
  /** Runs a tile's queries as the member; the gateway's member path by default. */
  readonly runQuery?: (caller: DashboardCaller, request: Request) => TileRunQuery;
  /** Compiles a tile's queries as the member; the executor's compile route by default. */
  readonly compileQuery?: (caller: DashboardCaller, request: Request) => TileCompileQuery;
  /** Tile results kept a short while; the shared cache by default, none to skip it. */
  readonly tileCache?: TileCache | null;
  /** The project's cache setting in seconds (Settings › Dashboards); reads the project's by default. */
  readonly readCacheSeconds?: (target: ProtocolDeploymentReleaseTarget) => Promise<number | null>;
}

/**
 * The app's dashboards (decision 0014 §5 and 0022 §5). Every member with
 * `chat:ask` creates them, Analysts included. A dashboard belongs to the member who created it and
 * is private: anyone else gets 404. Its owner can share it with the project,
 * read-only: others open it and Duplicate it into their own copy, and their
 * changes are refused with 403. Every read reports which tiles Published can
 * no longer run for a member, including tiles over tenant-scoped datasets.
 * Strictly same-origin: mutations by `Origin`, reads also by `Sec-Fetch-Site`.
 */
export async function handleDashboardsRequest(
  request: Request,
  path: readonly string[],
  dependencies: DashboardsDependencies,
): Promise<Response> {
  const mutation = request.method !== "GET";
  const sameOrigin =
    isSameOriginRequest(request) ||
    (!mutation && request.headers.get("sec-fetch-site") === "same-origin");
  if (!sameOrigin) return json({ error: "Invalid request origin." }, 403);
  const caller = await dependencies.authorize(request);
  if (!caller) return json({ error: "Sign in to see dashboards." }, 401);
  // Every role keeps dashboards (`chat:ask`); the project's theme is the editors' (below).
  if (!can(caller.role, "chat:ask"))
    return json({ error: "Your role cannot see dashboards." }, 403);

  const store = dependencies.store ?? (await import("./store"));
  const readWhole =
    dependencies.readContract ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract;
  const { scope } = caller;
  const viewer: Store.DashboardViewer = { ...scope, userId: caller.userId };
  // Everything below reads the release as this member may see it (`lib/dataset-access`).
  const readContract: ReadActiveContract = async (target) =>
    memberContract(viewer, await readWhole(target));
  const release = async (): Promise<ViewerRelease> => {
    const whole = await readWhole(caller.target);
    return {
      whole,
      open: await memberContract(viewer, whole),
      allCustomers: can(caller.role, "data:all-customers"),
    };
  };

  if (path.length === 0) {
    if (request.method === "GET") {
      const dashboards = await store.listDashboards(viewer);
      return json({ dashboards });
    }
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    const body = await readBody(request, createSchema);
    if (body instanceof Response) return body;
    const refused = await refuseTenantScoped(body.document, caller, readContract);
    if (refused) return refused;
    const full = await overCap(store, scope);
    if (full) return full;
    const dashboard = await store.createDashboard(viewer, body.document, body.author);
    return json({ dashboard }, 201);
  }

  if (path[0] === "theme") return handleTheme(request, path, caller, dependencies);

  // The tile editor's fields and filters, for changing an answer in the chat.
  if (path[0] === "fields" && path.length === 1) {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    const load = dependencies.loadFields ?? (await import("./view")).loadDashboardFields;
    return json(await load({ ...viewer, target: caller.target, role: caller.role }));
  }

  // The tile editor's preview of a tile not saved yet.
  if (path[0] === "tiles" && path[1] === "query" && path.length === 2) {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    const { tilePreviewSchema } = await import("./tile-endpoint");
    const body = await readBody(request, tilePreviewSchema);
    if (body instanceof Response) return body;
    return runTileResponse(
      request,
      caller,
      body.tile,
      body.display,
      body,
      readContract,
      dependencies,
      `preview:${caller.userId}`,
    );
  }

  // The SQL the tile editor's draft runs, for members who may see it (decision 0031).
  if (path[0] === "tiles" && path[1] === "sql" && path.length === 2) {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    if (!can(caller.role, "query:view-sql"))
      return json({ error: "Your role can't see a query's SQL." }, 403);
    const { tilePreviewSchema } = await import("./tile-endpoint");
    const body = await readBody(request, tilePreviewSchema);
    if (body instanceof Response) return body;
    const { compileDashboardTile } = await import("./tile-sql");
    const { admitted } = await import("./tile-cache");
    const outcome = await compileDashboardTile({
      tile: body.tile,
      display: body.display,
      body,
      role: caller.role,
      active: await readContract(caller.target),
      run: runnerFor(request, caller, dependencies),
      compile: compilerFor(request, caller, dependencies),
      signal: request.signal,
      admit: (work) => admitted(`preview:${caller.userId}`, work),
    });
    return outcome.ok
      ? json({ statements: outcome.statements, ...(outcome.error ? { error: outcome.error } : {}) })
      : json({ error: outcome.error }, outcome.status);
  }

  // A tile's whole result as a file, for the editor's draft or a chat answer.
  if (path[0] === "tiles" && path[1] === "export" && path.length === 2) {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    const { tileExportPreviewSchema } = await import("./tile-export");
    const body = await readBody(request, tileExportPreviewSchema);
    if (body instanceof Response) return body;
    return exportResponse(
      request,
      caller,
      body.tile,
      body.display,
      body,
      readContract,
      dependencies,
    );
  }

  const id = idSchema.safeParse(path[0]);
  if (!id.success) return notFound();

  // AN-V3: one saved funnel or retention tile, as the viewer (`lib/analyses/event-tiles.ts`).
  if (path[1] === "event-tiles" && path[3] === "query" && path.length === 4) {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    const { runSavedEventTile } = await import("@/lib/analyses/event-tiles");
    const dashboard = await store.readDashboard(viewer, id.data);
    if (dashboard && isClosedTile(dashboard, path[2], await release()))
      return json({ error: NO_ACCESS_TILE }, 403);
    return runSavedEventTile({
      dashboard,
      tileId: path[2],
      role: caller.role,
      active: await readContract(caller.target),
      run: runnerFor(request, caller, dependencies) as Parameters<
        typeof runSavedEventTile
      >[0]["run"],
    });
  }

  if (path[1] === "tiles" && path[3] === "export" && path.length === 4) {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    const { tileExportSchema } = await import("./tile-export");
    const body = await readBody(request, tileExportSchema);
    if (body instanceof Response) return body;
    const found = await savedTile(store, viewer, id.data, path[2], release);
    if (found instanceof Response) return found;
    const { dashboard, tile } = found;
    return exportResponse(
      request,
      caller,
      tile,
      dashboard.document.display,
      body,
      readContract,
      dependencies,
    );
  }

  // One saved tile as the viewer sees it: the server reads the tile, so a
  // viewer can only narrow it with the view, never run something else.
  if (path[1] === "tiles" && path[3] === "query" && path.length === 4) {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    const { tileRunSchema } = await import("./tile-endpoint");
    const body = await readBody(request, tileRunSchema);
    if (body instanceof Response) return body;
    const found = await savedTile(store, viewer, id.data, path[2], release);
    if (found instanceof Response) return found;
    const { dashboard, tile } = found;
    return runTileResponse(
      request,
      caller,
      tile,
      dashboard.document.display,
      body,
      readContract,
      dependencies,
      id.data,
      { dashboardId: id.data, tileId: tile.id },
    );
  }

  // What the dashboard page loads, for the chat's side pane, loaded lazily.
  if (path.length === 2 && path[1] === "view") {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    const load = dependencies.loadView ?? (await import("./view")).loadDashboardView;
    const view = await load({
      projectId: scope.projectId,
      target: caller.target,
      userId: caller.userId,
      role: caller.role,
      dashboardId: id.data,
    });
    return view ? json({ view }) : notFound();
  }

  if (path.length === 1) {
    if (request.method === "GET") {
      const dashboard = await store.readDashboard(viewer, id.data);
      if (!dashboard) return notFound();
      return json({
        dashboard: {
          ...dashboard,
          ...dashboardAsViewed(dashboard, await release()),
        },
      });
    }
    if (request.method === "PUT") {
      const own = await ownDashboard(store, viewer, id.data);
      if (own instanceof Response) return own;
      const body = await readBody(request, saveSchema);
      if (body instanceof Response) return body;
      const refused = await refuseTenantScoped(body.document, caller, readContract);
      if (refused) return refused;
      return saved(
        store,
        viewer,
        id.data,
        await store.saveDashboard(
          viewer,
          id.data,
          body.document,
          body.expectedRevision,
          body.author,
        ),
      );
    }
    if (request.method === "DELETE") {
      const dashboard = await store.readDashboard(viewer, id.data);
      if (!dashboard) return notFound();
      // Moderation: an Admin may delete any dashboard shared with the project, including one
      // whose owner has left. Another member's private dashboard never reaches this point.
      const moderate = !dashboard.mine && can(caller.role, "organization:manage");
      if (!dashboard.mine && !moderate)
        return json({ error: "Only its owner or an Admin can delete this dashboard." }, 403);
      if (!(await store.deleteDashboard(viewer, id.data, { moderate }))) return notFound();
      return new Response(null, { status: 204, headers: noStore });
    }
    return json({ error: "Method not allowed." }, 405);
  }

  if (path[1] === "share" && path.length === 2) {
    if (request.method !== "POST" && request.method !== "DELETE")
      return json({ error: "Method not allowed." }, 405);
    const own = await ownDashboard(store, viewer, id.data);
    if (own instanceof Response) return own;
    const dashboard = await store.setDashboardShared(viewer, id.data, request.method === "POST");
    return dashboard ? json({ dashboard }) : notFound();
  }

  if (path[1] === "tags" && path.length <= 3)
    return handleDashboardTags(request, id.data, path[2], store, viewer, caller.role, dependencies);

  if (path[1] === "duplicate" && path.length === 2) {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    const full = await overCap(store, scope);
    if (full) return full;
    // Tiles over data they can't use stay behind.
    const whose = await release();
    const dashboard = await store.duplicateDashboard(viewer, id.data, (original) =>
      original.mine ? original.document : openTilesOnly(original.document, whose),
    );
    return dashboard ? json({ dashboard }, 201) : notFound();
  }

  if (path[1] === "restore" && path.length === 2) {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    const own = await ownDashboard(store, viewer, id.data);
    if (own instanceof Response) return own;
    const body = await readBody(request, restoreSchema);
    if (body instanceof Response) return body;
    const version = await store.readDashboardVersion(viewer, id.data, body.revision);
    if (!version) return notFound();
    return saved(
      store,
      viewer,
      id.data,
      await store.saveDashboard(viewer, id.data, version.document, body.expectedRevision, "user"),
    );
  }

  if (path[1] !== "versions" || path.length > 3 || request.method !== "GET") return notFound();
  // History is the owner's working record, so a shared dashboard's stays with its owner.
  const own = await ownDashboard(store, viewer, id.data);
  if (own instanceof Response) return own;
  if (path.length === 2) {
    const versions = await store.listDashboardVersions(viewer, id.data);
    return versions.length > 0 ? json({ versions }) : notFound();
  }
  const revision = z.coerce.number().int().min(1).safeParse(path[2]);
  if (!revision.success) return notFound();
  const version = await store.readDashboardVersion(viewer, id.data, revision.data);
  return version ? json({ version }) : notFound();
}

/**
 * The viewer's own dashboard, or why they can't change it: 404 when they
 * can't see it (another member's private one), 403 when it is shared with
 * them read-only.
 */
async function ownDashboard(
  store: typeof Store,
  viewer: Store.DashboardViewer,
  dashboardId: string,
): Promise<Store.StoredDashboard | Response> {
  const dashboard = await store.readDashboard(viewer, dashboardId);
  if (!dashboard) return notFound();
  if (!dashboard.mine) return json({ error: NOT_YOURS }, 403);
  return dashboard;
}

/**
 * `POST /:id/tags` and `DELETE /:id/tags/:tag`, for the dashboard's owner, and
 * for Owners and Admins on any shared one. The store decides what each may do;
 * this reads the dashboard again to say what happened.
 */
async function handleDashboardTags(
  request: Request,
  dashboardId: string,
  removing: string | undefined,
  store: typeof Store,
  viewer: Store.DashboardViewer,
  role: string,
  dependencies: DashboardsDependencies,
) {
  if (request.method !== (removing ? "DELETE" : "POST"))
    return json({ error: "Method not allowed." }, 405);
  const before = await store.readDashboard(viewer, dashboardId);
  if (!before) return notFound();
  if (!before.mine && !can(role, "organization:manage")) return json({ error: NOT_YOURS }, 403);
  const tags = dependencies.tagStore ?? (await import("./tag-store"));

  if (removing) {
    await tags.removeDashboardTag(viewer, dashboardId, removing);
    const dashboard = await store.readDashboard(viewer, dashboardId);
    if (!dashboard) return notFound();
    return dashboard.tags.some((tag) => tag.id === removing)
      ? json({ error: LIMITED_TAG }, 403)
      : json({ dashboard });
  }
  const body = await readBody(request, tagSchema);
  if (body instanceof Response) return body;
  await tags.addDashboardTag(viewer, dashboardId, body.tagId);
  const dashboard = await store.readDashboard(viewer, dashboardId);
  if (!dashboard) return notFound();
  if (dashboard.tags.some((tag) => tag.id === body.tagId)) return json({ dashboard });
  return dashboard.tags.length >= MAX_TAGS_PER_DASHBOARD
    ? json({ error: `A dashboard can have ${MAX_TAGS_PER_DASHBOARD} tags.` }, 409)
    : json({ error: "Tag not found." }, 404);
}

/** The project's dashboard theme: every member reads it, editors save it. */
async function handleTheme(
  request: Request,
  path: readonly string[],
  { scope, userId, role }: DashboardCaller,
  dependencies: DashboardsDependencies,
) {
  if (path.length !== 1) return notFound();
  const themes = dependencies.themeStore ?? (await import("./theme-store"));
  if (request.method === "GET") return json({ theme: await themes.readDashboardTheme(scope) });
  if (request.method !== "PUT") return json({ error: "Method not allowed." }, 405);
  if (!can(role, "deployment:publish"))
    return json({ error: "Your role cannot change the dashboard theme." }, 403);
  const body = await readBody(request, themeSaveSchema);
  if (body instanceof Response) return body;
  const theme = await themes.saveDashboardTheme(scope, body.theme, body.expectedRevision, userId);
  if (theme !== "stale") return json({ theme });
  return json(
    {
      error: "Someone changed the dashboard theme since you opened it. Review it and try again.",
      theme: await themes.readDashboardTheme(scope),
    },
    409,
  );
}

async function runTileResponse(
  request: Request,
  caller: DashboardCaller,
  tile: AnalysisTile,
  display: ChartDisplay | undefined,
  body: TileRunBody,
  readContract: ReadActiveContract,
  dependencies: DashboardsDependencies,
  /** Whose tiles queue together: the dashboard's, or one member's previews. */
  admission: string,
  /** The saved tile, named in Logs; none for a preview. */
  origin?: { readonly dashboardId: string; readonly tileId: string },
) {
  const { runDashboardTile } = await import("./tile-endpoint");
  const { admitted, sharedTileCache } = await import("./tile-cache");
  const cache =
    dependencies.tileCache === undefined ? await sharedTileCache() : dependencies.tileCache;
  const active = await readContract(caller.target);
  const cacheSeconds = cache
    ? await (
        dependencies.readCacheSeconds ??
        (await import("@/lib/projects/dashboard-cache")).readDashboardCacheSeconds
      )(caller.target)
    : null;
  const outcome = await runDashboardTile({
    tile,
    display,
    body,
    role: caller.role,
    active,
    run: runnerFor(request, caller, dependencies, origin),
    target: caller.target,
    signal: request.signal,
    // Only the tile's own run queues: a cached tile answers past slow ones.
    admit: (work) => admitted(admission, work),
    ...(cache ? { cache, cacheSeconds } : {}),
  });
  return outcome.ok
    ? json(outcome.result)
    : json(
        {
          error: outcome.error,
          // The tile names the failed request, so a member can find it in Logs.
          ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
          ...(outcome.code ? { code: outcome.code } : {}),
          // No gateway slot was free for the whole wait: the tile asks again (`retryWhenBusy`).
          ...(outcome.busy ? { busy: true } : {}),
        },
        outcome.status,
      );
}

async function exportResponse(
  request: Request,
  caller: DashboardCaller,
  tile: AnalysisTile,
  display: ChartDisplay | undefined,
  body: Pick<TileRunBody, "view"> & { readonly format: "csv" | "xlsx" },
  readContract: ReadActiveContract,
  dependencies: DashboardsDependencies,
) {
  const { exportTile } = await import("./tile-export");
  return exportTile({
    tile,
    display,
    view: body.view,
    format: body.format,
    role: caller.role,
    active: await readContract(caller.target),
    run: runnerFor(request, caller, dependencies),
    signal: request.signal,
  });
}

/** How long a dashboard tile's query may run, at least (the envelope's ceiling, 120 s). */
export const DASHBOARD_QUERY_TIMEOUT_MS = MAX_REQUESTED_TIMEOUT_MS;

function runnerFor(
  request: Request,
  caller: DashboardCaller,
  dependencies: DashboardsDependencies,
  /** The saved tile asking, so Logs can name it. */
  origin?: { readonly dashboardId: string; readonly tileId: string },
) {
  return (
    dependencies.runQuery?.(caller, request) ??
    memberRunQuery({
      request,
      member: { userId: caller.userId },
      target: caller.target,
      ...(origin ? { origin: { kind: "dashboard-tile" as const, ...origin } } : {}),
      // Tiles load in the background, so their queries may run up to
      // the longer of 120 s and the connection's own limit.
      timeoutMs: DASHBOARD_QUERY_TIMEOUT_MS,
    })
  );
}

function compilerFor(
  request: Request,
  caller: DashboardCaller,
  dependencies: DashboardsDependencies,
): TileCompileQuery {
  return (
    dependencies.compileQuery?.(caller, request) ??
    (async (dataset, query, signal) => {
      const { compileMemberQuery } = await import("@/lib/gateway/member-compile");
      const traceparent = request.headers.get("traceparent");
      return compileMemberQuery({
        member: { userId: caller.userId },
        target: caller.target,
        dataset,
        query,
        ...(traceparent ? { traceparent } : {}),
        signal: signal ?? request.signal,
      });
    })
  );
}

async function saved(
  store: typeof Store,
  viewer: Store.DashboardViewer,
  dashboardId: string,
  result: Store.StoredDashboard | "stale" | null,
) {
  if (result === null) return notFound();
  if (result === "stale")
    return json(
      {
        error: "Someone changed this dashboard since you opened it. Reload to see their changes.",
        dashboard: await store.readDashboard(viewer, dashboardId),
      },
      409,
    );
  return json({ dashboard: result });
}

/**
 * A tile over a tenant-scoped dataset can't run for a member who can't read
 * across customers (decision 0022), so it is refused up front for them.
 */
async function refuseTenantScoped(
  document: AnalysisDocument,
  caller: { readonly target: ProtocolDeploymentReleaseTarget; readonly role: string },
  readContract: ReadActiveContract,
) {
  if (document.tiles.length === 0 || can(caller.role, "data:all-customers")) return null;
  const active = await readContract(caller.target);
  const message = active
    ? tenantScopedMessage(tenantScopedDatasets(document, active.deployment))
    : null;
  return message ? json({ error: message }, 400) : null;
}

/** The project's dashboard count at its cap: 409, or null when another fits. */
async function overCap(store: typeof Store, scope: Store.DashboardScope) {
  return (await store.countDashboards(scope)) >= store.MAX_DASHBOARDS_PER_PROJECT
    ? json({ error: "This project has too many dashboards. Delete one first." }, 409)
    : null;
}

/** A saved tile and its dashboard, as the viewer sees them: 404, or 403 where its data is closed to them. */
async function savedTile(
  store: typeof Store,
  viewer: Store.DashboardViewer,
  dashboardId: string,
  tileId: string | undefined,
  release: () => Promise<ViewerRelease>,
): Promise<{ dashboard: Store.StoredDashboard; tile: AnalysisTile } | Response> {
  const dashboard = await store.readDashboard(viewer, dashboardId);
  const tile = dashboard?.document.tiles.find((item) => item.id === tileId);
  if (!dashboard || !tile) return notFound();
  if (!dashboard.mine && isClosedTile(dashboard, tile.id, await release()))
    return json({ error: NO_ACCESS_TILE }, 403);
  return { dashboard, tile };
}

async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | Response> {
  const body = await readJsonBody(request, schema, MAX_ANALYSIS_BYTES * 2);
  if (body.ok) return body.data;
  if (body.reason === "too-large") return json({ error: "The dashboard is too large." }, 413);
  if (body.reason === "not-json") return json({ error: "Send a JSON body." }, 400);
  return json({ error: "The dashboard is invalid.", issues: body.issues.slice(0, 10) }, 400);
}
