import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { z } from "zod";
import {
  tileFilterSchema,
  type AnalysisTile,
  type ChartDisplay,
  type TileFilter,
} from "@/lib/analyses/document";
import { tilesOutsidePermission } from "@/lib/analyses/permission";
import { queryOutcome, type AnswerQuery, type QueryOutcome } from "@/lib/analyses/run-query";
import type * as AnalysesStore from "@/lib/analyses/store";
import { readAnalysisForViewer } from "@/lib/analyses/viewer-access";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  runTileWithin,
  tilePreviewSchema,
  tileRunSchema,
  type TileRunBody,
} from "@/lib/dashboards/tile-endpoint";
import type { TileRunQuery } from "@/lib/dashboards/tile-runner";
import type { TileCache } from "@/lib/dashboards/tile-cache";
import type { EmbedAuthentication } from "@/lib/embed-tokens/authenticate";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { datasetEndpointPath, embedChatCatalog } from "./catalog";
import { endUserDashboardCatalog } from "./dashboard-catalog";
import { gatewayQuery } from "./gateway-query";
import { pageFilterContext } from "./page-filters";

/**
 * Analysis tiles run on the server for embedded end users, the way
 * the app's dashboards run them for members: the chart's questions are
 * asked of ClickHouse (a table's page, ranked categories with an exact
 * "Other", a timeline at a grain that fits) rather than worked out from rows
 * in the browser.
 *
 * - `POST /embed/dashboards/{dashboardId}/tiles/{tileId}/query`: a saved tile,
 *   read from an analysis the end user may open, never from the body.
 * - `POST /embed/tiles/query`: a draft tile the body carries.
 *
 * Only datasets and fields in the token's permission set are used: a tile on
 * any other dataset answers like one that doesn't exist. Every query the
 * runner issues goes through the gateway as the end user (`gatewayQuery`),
 * so their tenant, constraints, permission set, limits, metering and request
 * logs apply. Results are cached for the same end user only (see `cacheScope`).
 */

const pageFilters = z.array(tileFilterSchema).max(10).optional();
const savedBodySchema = tileRunSchema.extend({ pageFilters });
const draftBodySchema = tilePreviewSchema.extend({ pageFilters });
const idSchema = z.string().uuid();
const MAX_BODY_BYTES = 64 * 1024;

const noStore = { "Cache-Control": "no-store" };
const error = (
  status: number,
  code: string,
  message: string,
  headers: HeadersInit = {},
  /** No gateway slot was free for the whole wait: the tile asks again (`retryWhenBusy`). */
  busy?: true,
) =>
  Response.json(
    { error: { code, message, ...(busy ? { busy } : {}) } },
    { status, headers: { ...noStore, ...Object.fromEntries(new Headers(headers)) } },
  );
const datasetNotFound = () =>
  error(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "No dataset is published with that name.");
const dashboardNotFound = () => error(404, "HQ_CLOUD_DASHBOARD_NOT_FOUND", "Dashboard not found.");

export type EmbedTileRoute =
  | { readonly kind: "saved"; readonly dashboardId: string; readonly tileId: string }
  | { readonly kind: "draft" };

export interface EmbedTileDependencies {
  readonly authenticate?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<EmbedAuthentication>;
  readonly readContract?: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly store?: Pick<typeof AnalysesStore, "readVisibleAnalysis">;
  readonly runQuery?: typeof gatewayQuery;
  readonly now?: () => Date;
  /** The tile result cache; null turns it off (tests). Defaults to the deployment's shared one. */
  readonly tileCache?: TileCache | null;
  /** The project's cache setting in seconds (Settings › Dashboards); reads the project's by default. */
  readonly readCacheSeconds?: (target: ProtocolDeploymentReleaseTarget) => Promise<number | null>;
}

/** The first refusal the gateway gave a tile's queries: its status, code and retry hint. */
type GatewayRefusal = {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly retryAfter: string | null;
  readonly busy?: true;
};

export async function handleEmbedTileRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  route: EmbedTileRoute,
  dependencies: EmbedTileDependencies = {},
): Promise<Response> {
  if (request.method !== "POST")
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Use POST to run a tile.");
  let target: ProtocolDeploymentReleaseTarget;
  try {
    const protocolName = protocolNameOfTarget(requestedTarget);
    if (protocolName === null) throw new Error("Not a project target.");
    target = projectProtocolTarget(protocolName);
  } catch {
    return error(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "Gateway resource not found.");
  }
  const endUser = await (dependencies.authenticate ?? authenticateEndUserRequest)(request, target);
  if (!endUser.ok) return refuseEndUserRequest(endUser, request);

  let raw: unknown;
  try {
    raw = JSON.parse(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch (cause) {
    return cause instanceof RequestBodyTooLargeError
      ? error(413, "HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE", "The tile is too large.")
      : error(400, "HQ_CLOUD_SEMANTIC_QUERY_INVALID", "Send a JSON body.");
  }
  // The saved route's schema is strict: a tile in its body is refused, not run.
  const parsed =
    route.kind === "saved" ? savedBodySchema.safeParse(raw) : draftBodySchema.safeParse(raw);
  if (!parsed.success)
    return error(
      400,
      "HQ_CLOUD_SEMANTIC_QUERY_INVALID",
      route.kind === "saved" ? "Send the view to run the tile with." : "Send a tile to run.",
    );
  const body: TileRunBody & {
    readonly pageFilters?: readonly TileFilter[];
    readonly tile?: AnalysisTile;
    readonly display?: ChartDisplay;
  } = parsed.data;

  const readContract =
    dependencies.readContract ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract;
  let active: Promise<ActiveDeploymentContract | undefined> | undefined;
  const readActive = () => (active ??= readContract(target));
  const permission = endUser.permissionSet.datasets;

  let tile: AnalysisTile;
  let display: ChartDisplay | undefined;
  if (route.kind === "saved") {
    const id = idSchema.safeParse(route.dashboardId);
    if (!id.success) return dashboardNotFound();
    const store = dependencies.store ?? (await import("@/lib/analyses/store"));
    const found = await readAnalysisForViewer(
      store,
      {
        projectId: endUser.credential.projectId,
        tenantKey: endUser.tenantId,
        subject: endUser.subject,
      },
      id.data,
      permission,
      async () => (await readActive())?.deployment,
    );
    if (found === "not-found") return dashboardNotFound();
    if (found === "no-access")
      return error(
        403,
        "HQ_CLOUD_DASHBOARD_NO_ACCESS",
        "This dashboard uses data you don't have access to.",
      );
    const saved = found.document.tiles.find((item) => item.id === route.tileId);
    if (!saved) return dashboardNotFound();
    tile = saved;
    display = found.document.display;
  } else {
    tile = body.tile!;
    display = body.display;
  }

  const snapshot = await readActive();
  const deployment = snapshot?.deployment;
  // Outside the permission set answers exactly like a dataset that isn't published.
  if (
    !deployment ||
    !Object.hasOwn(permission, tile.dataset) ||
    !datasetEndpointPath(deployment, tile.dataset)
  )
    return datasetNotFound();
  const catalog = embedChatCatalog(deployment, endUser.principal, permission);
  if (!catalog.datasets.some((dataset) => dataset.name === tile.dataset)) return datasetNotFound();
  // A field the set hides and one the release doesn't have are answered alike.
  if (tilesOutsidePermission([tile], permission, deployment).length > 0)
    return error(
      400,
      "HQ_CLOUD_SEMANTIC_QUERY_INVALID",
      "The tile uses a field that isn't available.",
    );

  const page = body.pageFilters?.length ? pageFilterContext(body.pageFilters, catalog) : null;
  if (page && !page.ok)
    return error(
      400,
      "HQ_CLOUD_EMBED_PAGE_FILTER_INVALID",
      "A page filter isn't one this embed offers.",
    );

  const allowed = new Set(catalog.datasets.map((dataset) => dataset.name));
  const runQuery = dependencies.runQuery ?? gatewayQuery;
  let refusal: GatewayRefusal | null = null;
  const run: TileRunQuery = async (dataset, query, signal): Promise<QueryOutcome> => {
    const endpoint = allowed.has(dataset) ? datasetEndpointPath(deployment, dataset) : null;
    if (!endpoint)
      return { ok: false, status: 404, message: "No dataset is published with that name." };
    // A run shared through the tile cache aborts on its own signal, not this request's.
    const response = await runQuery(request, target, endpoint, query, signal);
    if (!response.ok && !refusal) {
      const failed = (await response
        .clone()
        .json()
        .catch(() => null)) as {
        error?: { code?: unknown; message?: unknown; busy?: unknown };
      } | null;
      refusal = {
        status: response.status,
        code:
          typeof failed?.error?.code === "string"
            ? failed.error.code
            : "HQ_CLOUD_EMBED_TILE_FAILED",
        message:
          typeof failed?.error?.message === "string"
            ? failed.error.message
            : "The query could not run.",
        retryAfter: response.headers.get("retry-after"),
        ...(response.status === 429 && failed?.error?.busy === true ? { busy: true as const } : {}),
      };
    }
    return queryOutcome(response);
  };

  const fields = endUserDashboardCatalog(deployment, catalog);
  const cache =
    dependencies.tileCache === undefined
      ? await (await import("@/lib/dashboards/tile-cache")).sharedTileCache()
      : dependencies.tileCache;
  const cacheSeconds =
    cache && snapshot
      ? await (
          dependencies.readCacheSeconds ??
          (await import("@/lib/projects/dashboard-cache")).readDashboardCacheSeconds
        )(target)
      : null;
  /** The viewer closed the page or moved on: nobody reads the answer. */
  const gone = () => new Response(null, { status: 499, headers: noStore });
  const outcome = await runTileWithin({
    signal: request.signal,
    tile,
    display,
    body,
    deployment,
    filters: fields.filters,
    fields: fields.fields,
    run,
    ...(dependencies.now ? { now: dependencies.now() } : {}),
    // Page filters only narrow, and only through filters the tile's dataset declares.
    ...(page?.ok ? { narrow: (query: AnswerQuery) => page.narrow(tile.dataset, query) } : {}),
    // End users share nothing. The key holds everything that decides what
    // this one may see (tenant, subject, permission set, principal, and the
    // token's constraints, which the gateway adds to the query after this key
    // is made), so a hit is only ever their own earlier result under the same
    // token rules: a refresh, a page back, a second tab.
    ...(cache && snapshot
      ? {
          cache,
          cacheScope: [
            "embed",
            target,
            snapshot.activationRevision,
            endUser.tenantId ?? null,
            endUser.subject,
            permission,
            endUser.principal,
            endUser.constraints ?? [],
          ],
          cacheSeconds,
        }
      : {}),
  }).catch((cause: unknown) => {
    if (request.signal.aborted) return null;
    throw cause;
  });
  if (!outcome || request.signal.aborted) return gone();
  if (outcome.ok) return Response.json(outcome.result, { headers: noStore });
  const refused = refusal as GatewayRefusal | null;
  if (refused && refused.status === outcome.status)
    return error(
      refused.status,
      refused.code,
      refused.message,
      refused.retryAfter ? { "Retry-After": refused.retryAfter } : {},
      refused.busy,
    );
  // Refused in a run another view of this end user's started: it saw the response, this one the
  // outcome, which still says the gateway's code and whether to ask again.
  if (outcome.status === 429)
    return error(
      429,
      outcome.code ?? "HQ_CLOUD_EMBED_TILE_FAILED",
      outcome.error,
      {},
      outcome.busy,
    );
  return error(
    outcome.status,
    outcome.status >= 500 ? "HQ_CLOUD_EMBED_TILE_FAILED" : "HQ_CLOUD_SEMANTIC_QUERY_INVALID",
    outcome.error,
  );
}
