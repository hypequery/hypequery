import { PROTOCOL_TARGET_ENVIRONMENT } from "@/lib/projects/protocol-target";

/**
 * The app's deployment protocol URLs name a project only (decision 0014 §8):
 * `/v1/deployments/targets/{protocolName}/{action}`. Core's handler still
 * parses `/targets/{project}/{environment}/{action}`, so a project path is
 * rewritten to that internal form with the fixed protocol token before Core
 * sees it.
 *
 * Published CLIs 1.26.0–1.29.0 still call
 * `/v1/deployments/targets/{protocolName}/{environment}/{action}`. Until the
 * hypequery-core CLI follow-up (project-only deploy URLs) ships, the
 * `production` form is served as an exact alias of the project path, so those
 * CLIs keep reading live state and keep the stale-deploy guard. Any other
 * environment segment answers 410 (never 404: an old CLI reads a 404 on
 * `state` as "nothing is live" and would submit unguarded).
 */
export const SUBMISSIONS_PATH = "/v1/deployments/submissions";

const TARGET_ACTIONS = [
  "activation",
  "activations",
  "state",
  "source",
  "endpoints",
  "client-contract",
] as const;
export type DeploymentTargetAction = (typeof TARGET_ACTIONS)[number];

const ACTION = `(${TARGET_ACTIONS.join("|")})`;
const TARGET_PATH = new RegExp(`^/v1/deployments/targets/([^/]+)/${ACTION}$`);
/** The pre-track-X shape: `/targets/{project}/{environment}/{action}`. */
const ENVIRONMENT_TARGET_PATH = new RegExp(`^/v1/deployments/targets/([^/]+)/([^/]+)/${ACTION}$`);

export type DeploymentRoute =
  | { readonly kind: "submissions" }
  | {
      readonly kind: "target";
      /** Still percent-encoded, exactly as it appeared in the URL. */
      readonly encodedProject: string;
      readonly action: DeploymentTargetAction;
    }
  /** A target path naming an environment other than `production`: answered 410. */
  | { readonly kind: "environment" };

/**
 * Undefined for any path the app does not serve. `/targets/{p}/production/{action}`
 * parses exactly like `/targets/{p}/{action}`.
 */
export function parseDeploymentRoute(pathname: string): DeploymentRoute | undefined {
  if (pathname === SUBMISSIONS_PATH) return { kind: "submissions" };
  const project = pathname.match(TARGET_PATH);
  if (project) {
    return {
      kind: "target",
      encodedProject: project[1] ?? "",
      action: project[2] as DeploymentTargetAction,
    };
  }
  const legacy = pathname.match(ENVIRONMENT_TARGET_PATH);
  if (!legacy) return undefined;
  if (legacy[2] !== PROTOCOL_TARGET_ENVIRONMENT) return { kind: "environment" };
  return {
    kind: "target",
    encodedProject: legacy[1] ?? "",
    action: legacy[3] as DeploymentTargetAction,
  };
}

/** The request Core's handler parses: the same request at the internal target path. */
export function toCoreDeploymentRequest(
  request: Request,
  route: Extract<DeploymentRoute, { kind: "target" }>,
): Request {
  const url = new URL(request.url);
  url.pathname = `/v1/deployments/targets/${route.encodedProject}/${PROTOCOL_TARGET_ENVIRONMENT}/${route.action}`;
  const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body !== null;
  return new Request(url, {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    ...(hasBody ? { body: request.body, duplex: "half" } : {}),
  } as RequestInit);
}

export function deploymentRouteNotFound(): Response {
  return Response.json(
    { error: { code: "HQ_CONTROL_NOT_FOUND", message: "Deployment route not found." } },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}

/** The app has no environments to address; the caller's CLI predates that. */
export function deploymentRouteProjectsOnly(): Response {
  return Response.json(
    {
      error: {
        code: "HQ_CONTROL_PROJECTS_ONLY",
        message:
          "hypequery has projects only. Upgrade @hypequery/cli and run `hypequery login` again.",
      },
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
