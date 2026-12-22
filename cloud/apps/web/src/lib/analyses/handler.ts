import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { z } from "zod";
import type { EmbedAuthentication } from "@/lib/embed-tokens/authenticate";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { gatewayLimiterIdentity } from "@/lib/limits/execution-limiter";
import type { GatewayExecutionLimiter } from "@/lib/limits/shared-limiter";
import { readJsonBody } from "@/lib/http/bounded-body";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { analysisDocumentSchema, MAX_ANALYSIS_BYTES, type AnalysisDocument } from "./document";
import { copyTitle } from "./copy-title";
import { documentDrift } from "./drift";
import { analysisHiddenFromViewer, analysisOutsidePermission } from "./permission";
import { readAnalysisForViewer } from "./viewer-access";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import type * as Store from "./store";

const noStore = { "Cache-Control": "no-store" };
const idSchema = z.string().uuid();
const createSchema = z.object({ document: analysisDocumentSchema }).strict();
const saveSchema = z
  .object({ document: analysisDocumentSchema, expectedRevision: z.number().int().min(1) })
  .strict();

function json(body: unknown, status = 200, headers: HeadersInit = {}) {
  return Response.json(body, {
    status,
    headers: { ...noStore, ...Object.fromEntries(new Headers(headers)) },
  });
}

const notFound = () =>
  json({ error: { code: "HQ_CLOUD_DASHBOARD_NOT_FOUND", message: "Dashboard not found." } }, 404);

export interface AnalysesDependencies {
  readonly authenticate?: (
    request: Request,
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<EmbedAuthentication>;
  readonly store?: typeof Store;
  readonly readContract?: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly limiter?: GatewayExecutionLimiter;
}

/**
 * End users' analyses (decision 0015 §7), behind the same end-user
 * tokens as embedded queries. Each end user sees and edits only their own;
 * tiles may only use datasets in their permission set; every read reports
 * which tiles the published contract can no longer run.
 */
export async function handleAnalysesRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  path: readonly string[],
  dependencies: AnalysesDependencies = {},
): Promise<Response> {
  let target: ProtocolDeploymentReleaseTarget;
  try {
    const protocolName = protocolNameOfTarget(requestedTarget);
    if (protocolName === null) throw new Error("Not a project target.");
    target = projectProtocolTarget(protocolName);
  } catch {
    return notFound();
  }
  const authenticate = dependencies.authenticate ?? authenticateEndUserRequest;
  const endUser = await authenticate(request, target);
  if (!endUser.ok) return refuseEndUserRequest(endUser, request);

  const store = dependencies.store ?? (await import("./store"));
  const readContract =
    dependencies.readContract ??
    (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract;
  const owner = {
    projectId: endUser.credential.projectId,
    tenantKey: endUser.tenantId,
    subject: endUser.subject,
  };
  const allowed = new Set(Object.keys(endUser.permissionSet.datasets));
  const method = request.method;

  // Writes share the end user's gateway bucket, like their queries.
  if (method === "POST" || method === "PUT" || method === "DELETE") {
    const limiter =
      dependencies.limiter ?? (await import("@/lib/limits/shared-limiter")).gatewayExecutionLimiter;
    const permit = await limiter.acquire({
      projectId: owner.projectId,
      identity: gatewayLimiterIdentity(owner.projectId, {
        kind: "embed",
        credentialId: endUser.credential.credentialId,
        subject: endUser.subject,
      }),
      // As for queries: an outage mustn't give every subject its own bucket.
      fallbackIdentity: gatewayLimiterIdentity(owner.projectId, {
        kind: "credential",
        credentialId: endUser.credential.credentialId,
      }),
    });
    if (!permit.allowed) {
      return json(
        {
          error: {
            code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
            message: "Too many requests. Try again shortly.",
          },
        },
        429,
        { "Retry-After": String(permit.retryAfterSeconds) },
      );
    }
    try {
      return await write(method, request, path, {
        owner,
        allowed,
        permission: endUser.permissionSet.datasets,
        store,
        target,
        readContract,
      });
    } finally {
      permit.release();
    }
  }
  if (method !== "GET")
    return json(
      { error: { code: "HQ_CLOUD_METHOD_NOT_ALLOWED", message: "Method not allowed." } },
      405,
    );

  if (path.length === 0) {
    // `?scope=shared`: what's shared in the tenant that this end user may open, for the Library.
    if (new URL(request.url).searchParams.get("scope") !== "shared")
      return json({ dashboards: await store.listAnalyses(owner) });
    const shared = await store.listSharedAnalyses(owner);
    const deployment = shared.some((analysis) => !analysis.mine)
      ? (await readContract(target))?.deployment
      : undefined;
    return json({
      dashboards: shared
        .filter(
          (analysis) =>
            analysis.mine ||
            !analysisHiddenFromViewer(
              analysis.document,
              endUser.permissionSet.datasets,
              deployment,
            ),
        )
        .map(({ document, ...analysis }) => ({
          ...analysis,
          tileCount: document.tiles.length,
          tileTypes: tileTypes(document),
          shared: true,
        })),
    });
  }
  const id = idSchema.safeParse(path[0]);
  if (!id.success) return notFound();

  if (path.length === 1) {
    const found = await readForViewer(
      store,
      owner,
      id.data,
      endUser.permissionSet.datasets,
      target,
      readContract,
    );
    if (found instanceof Response) return found;
    return json({ dashboard: await withDrift(found, { target, allowed, readContract }) });
  }
  if (path[1] !== "versions" || path.length > 3) return notFound();
  if (path.length === 2) {
    const versions = await store.listAnalysisVersions(owner, id.data);
    return versions.length > 0 ? json({ versions }) : notFound();
  }
  const revision = z.coerce.number().int().min(1).safeParse(path[2]);
  if (!revision.success) return notFound();
  const version = await store.readAnalysisVersion(owner, id.data, revision.data);
  return version ? json({ version }) : notFound();
}

/**
 * An analysis the end user may open: their own, or one shared in their
 * tenant that shows nothing their permission set hides. A viewer without
 * that coverage gets a no-access answer; one outside the tenant, a 404.
 * Drift isn't a coverage problem: broken tiles show as broken.
 */
async function readForViewer(
  store: typeof Store,
  viewer: Store.AnalysisOwner,
  analysisId: string,
  permission: EmbedPermissionSetDatasets,
  target: ProtocolDeploymentReleaseTarget,
  readContract: NonNullable<AnalysesDependencies["readContract"]>,
) {
  const found = await readAnalysisForViewer(
    store,
    viewer,
    analysisId,
    permission,
    async () => (await readContract(target))?.deployment,
  );
  if (found === "not-found") return notFound();
  if (found === "no-access") {
    return json(
      {
        error: {
          code: "HQ_CLOUD_DASHBOARD_NO_ACCESS",
          message: "This dashboard uses data you don't have access to.",
        },
      },
      403,
    );
  }
  return found;
}

type DriftContext = {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly allowed: ReadonlySet<string>;
  readonly readContract: NonNullable<AnalysesDependencies["readContract"]>;
};

/** The analysis with what the viewer would see fail: broken tiles, and shared filters no tile's dataset declares. */
async function withDrift<T extends { readonly document: AnalysisDocument }>(
  analysis: T,
  { target, allowed, readContract }: DriftContext,
) {
  const deployment = (await readContract(target))?.deployment;
  return { ...analysis, ...documentDrift(analysis.document, deployment, allowed) };
}

/** The end user's library at its cap: 409, or null when another fits. */
async function overLimit(store: typeof Store, owner: Store.AnalysisOwner) {
  if ((await store.countAnalyses(owner)) < store.MAX_ANALYSES_PER_OWNER) return null;
  return json(
    {
      error: {
        code: "HQ_CLOUD_DASHBOARD_LIMIT",
        message: `You can keep up to ${store.MAX_ANALYSES_PER_OWNER} dashboards. Delete one to save another.`,
      },
    },
    409,
  );
}

async function readDocumentBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | Response> {
  const body = await readJsonBody(request, schema, MAX_ANALYSIS_BYTES * 2);
  if (body.ok) return body.data;
  if (body.reason === "too-large")
    return json(
      { error: { code: "HQ_CLOUD_DASHBOARD_TOO_LARGE", message: "The dashboard is too large." } },
      413,
    );
  if (body.reason === "not-json")
    return json(
      { error: { code: "HQ_CLOUD_DASHBOARD_INVALID", message: "Send a JSON body." } },
      400,
    );
  return json(
    {
      error: {
        code: "HQ_CLOUD_DASHBOARD_INVALID",
        message: "The dashboard document is invalid.",
        details: { issues: body.issues.slice(0, 5) },
      },
    },
    400,
  );
}

async function outsidePermissionSet(
  document: AnalysisDocument,
  permission: EmbedPermissionSetDatasets,
  target: ProtocolDeploymentReleaseTarget,
  readContract: NonNullable<AnalysesDependencies["readContract"]>,
) {
  // A dataset outside the set needs no contract to refuse.
  if (document.tiles.some((tile) => !Object.hasOwn(permission, tile.dataset))) return true;
  return analysisOutsidePermission(document, permission, (await readContract(target))?.deployment);
}

/** Each tile's chart type, as the Library's card sketches it (as the store's list does). */
function tileTypes(document: AnalysisDocument): string[] {
  return document.tiles.map((tile) => ("chart" in tile && tile.chart ? tile.chart.type : "bar"));
}

const unavailableDataset = () =>
  json(
    {
      error: {
        code: "HQ_CLOUD_DASHBOARD_DATASET_UNAVAILABLE",
        message: "A tile uses a dataset that isn't available to you.",
      },
    },
    400,
  );

async function write(
  method: "POST" | "PUT" | "DELETE",
  request: Request,
  path: readonly string[],
  context: {
    readonly owner: Store.AnalysisOwner;
    readonly allowed: ReadonlySet<string>;
    readonly permission: EmbedPermissionSetDatasets;
    readonly store: typeof Store;
    readonly target: ProtocolDeploymentReleaseTarget;
    readonly readContract: NonNullable<AnalysesDependencies["readContract"]>;
  },
): Promise<Response> {
  const { owner, allowed, permission, store, target, readContract } = context;

  // Sharing: POST or DELETE /{id}/share, by the owner only.
  if (path.length === 2 && path[1] === "share" && (method === "POST" || method === "DELETE")) {
    const id = idSchema.safeParse(path[0]);
    if (!id.success) return notFound();
    const shared = await store.setAnalysisShared(owner, id.data, method === "POST");
    return shared ? json({ shared: shared.sharedAt !== null }) : notFound();
  }

  // Duplicate to edit: POST /{id}/duplicate copies what the viewer may open
  // into their own library.
  if (path.length === 2 && path[1] === "duplicate" && method === "POST") {
    const id = idSchema.safeParse(path[0]);
    if (!id.success) return notFound();
    const source = await readForViewer(store, owner, id.data, permission, target, readContract);
    if (source instanceof Response) return source;
    // The copy is a new analysis, so it meets what creating one requires,
    // whoever owns the source.
    if (await outsidePermissionSet(source.document, permission, target, readContract)) {
      return unavailableDataset();
    }
    const full = await overLimit(store, owner);
    if (full) return full;
    const copy = analysisDocumentSchema.safeParse({
      ...source.document,
      title: copyTitle(source.document.title),
    });
    if (!copy.success) {
      return json(
        {
          error: {
            code: "HQ_CLOUD_DASHBOARD_INVALID",
            message: "This dashboard can't be copied as it is. Open it and save it first.",
          },
        },
        409,
      );
    }
    const created = await store.createAnalysis(owner, copy.data, "user");
    return json({ dashboard: await withDrift(created, { target, allowed, readContract }) }, 201);
  }

  if (method === "POST") {
    if (path.length !== 0) return notFound();
    const body = await readDocumentBody(request, createSchema);
    if (body instanceof Response) return body;
    if (await outsidePermissionSet(body.document, permission, target, readContract)) {
      return unavailableDataset();
    }
    const full = await overLimit(store, owner);
    if (full) return full;
    const created = await store.createAnalysis(owner, body.document, "user");
    return json({ dashboard: await withDrift(created, { target, allowed, readContract }) }, 201);
  }

  const id = path.length === 1 ? idSchema.safeParse(path[0]) : null;
  if (!id?.success) return notFound();
  if (method === "DELETE") {
    return (await store.deleteAnalysis(owner, id.data)) ? json({ deleted: true }) : notFound();
  }
  const body = await readDocumentBody(request, saveSchema);
  if (body instanceof Response) return body;
  if (await outsidePermissionSet(body.document, permission, target, readContract)) {
    return unavailableDataset();
  }
  const saved = await store.saveAnalysis(
    owner,
    id.data,
    body.document,
    body.expectedRevision,
    "user",
  );
  if (saved === "stale") {
    return json(
      {
        error: {
          code: "HQ_CLOUD_DASHBOARD_STALE",
          message:
            "This dashboard changed since you opened it. Reload it and apply your change again.",
        },
      },
      409,
    );
  }
  if (!saved) return notFound();
  return json({ dashboard: await withDrift(saved, { target, allowed, readContract }) });
}
