import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

import { readMemberContract } from "@/lib/control-plane/member-contract";
import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

import { canDeploymentCredentialAccess } from "../deployment-credentials/token";
import { cloudClientContract } from "../client-contract/live-client-contract";
import { createHostedEndpoints } from "../endpoints/hosted-endpoints";
import { publicAppOrigin } from "../config/public-origin";
import { endpointSlugForTarget } from "../endpoints/customer-target";
import { readActivationState } from "./activation-state";
import { readActiveDeploymentContract } from "./active-contract";
import { parseDeploymentRoute } from "./protocol-route";
import {
  cloudDeploymentAuthenticator,
  memberMayAccess,
  resolveDeploymentTargetAccess,
  type CloudDeploymentPrincipal,
} from "./access";
import { CLOUD_DEPLOYMENT_ACCEPTS } from "./deployment-accepts";
import {
  readReleaseSource,
  postgresDeploymentActivationRegistry,
  readVerifiedStoredDeploymentRelease,
} from "./postgres";

const NO_STORE = { "Cache-Control": "no-store" };

export type LiveDeploymentSource = {
  readonly entrypoint: string;
  readonly revision?: {
    readonly kind: "git";
    readonly commit: string;
    readonly branch?: string;
    readonly dirty: boolean;
  };
  readonly files: readonly {
    readonly path: string;
    readonly sha256: string;
    readonly byteLength: number;
    readonly contentsBase64: string;
  }[];
};

export type LiveDeploymentSnapshot = {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly active: null | {
    readonly revision: string;
    readonly releaseIdentity: string;
    readonly activatedAt: string;
    readonly restored: boolean;
    /** Where the live model was authored; a code deploy over `cloud` needs --take-ownership. */
    readonly authoredIn: "code" | "cloud";
    readonly hasSource: boolean;
    readonly source?: LiveDeploymentSource;
  };
};

async function readLiveDeployment(
  target: ProtocolDeploymentReleaseTarget,
  includeSource: boolean,
): Promise<LiveDeploymentSnapshot> {
  const current = await postgresDeploymentActivationRegistry.current(target);
  if (!current) return { target, active: null };

  const release = await readVerifiedStoredDeploymentRelease(current.releaseIdentity);
  if (!release) throw new Error("The active deployment could not be verified.");
  const manifestSource = release.bundle.manifest.source;
  const [authored, activation] = await Promise.all([
    readReleaseSource(current.releaseIdentity),
    readActivationState(release.projectId, current.revision),
  ]);
  if (!activation) throw new Error("The active deployment's activation is missing.");

  let source: LiveDeploymentSource | undefined;
  if (includeSource && manifestSource) {
    const filesByPath = new Map(release.bundle.files.map((file) => [file.path, file] as const));
    source = {
      entrypoint: manifestSource.entrypoint,
      ...(manifestSource.revision ? { revision: manifestSource.revision } : {}),
      files: manifestSource.files.map((file) => {
        const stored = filesByPath.get(`${manifestSource.root}/${file.path}`);
        if (!stored) {
          throw new Error("The active source snapshot is incomplete.");
        }
        return {
          path: file.path,
          sha256: file.sha256,
          byteLength: file.byteLength,
          contentsBase64: stored.contentsBase64,
        };
      }),
    };
  }

  return {
    target,
    active: {
      revision: current.revision,
      releaseIdentity: current.releaseIdentity,
      activatedAt: current.activatedAt,
      restored: activation.restored,
      authoredIn: authored === "chat" ? "cloud" : "code",
      hasSource: Boolean(manifestSource),
      ...(source ? { source } : {}),
    },
  };
}

function bearerToken(request: Request) {
  const match = request.headers.get("authorization")?.match(/^Bearer ([\x21-\x7e]{1,4096})$/);
  return match?.[1] ?? null;
}

function jsonError(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status, headers: NO_STORE });
}

/**
 * `endpoints` and `client-contract` need no more than `state`: URLs, dataset
 * names and published field types, no source.
 */
type LiveResource = "state" | "source" | "endpoints" | "client-contract";

const LIVE_RESOURCES: readonly string[] = [
  "state",
  "source",
  "endpoints",
  "client-contract",
] satisfies readonly LiveResource[];

/**
 * `/v1/deployments/targets/{protocolName}/{resource}`, or its
 * `/{protocolName}/production/{resource}` alias for published CLIs (see
 * protocol-route.ts). Any other environment segment is not a live resource.
 */
function requestTarget(url: URL) {
  const route = parseDeploymentRoute(url.pathname);
  if (route?.kind !== "target" || !LIVE_RESOURCES.includes(route.action)) return null;
  try {
    return {
      target: projectProtocolTarget(decodeURIComponent(route.encodedProject)),
      resource: route.action as LiveResource,
    };
  } catch {
    return { error: true as const };
  }
}

async function authorized(
  principal: CloudDeploymentPrincipal,
  target: ProtocolDeploymentReleaseTarget,
  resource: LiveResource,
) {
  const access = await resolveDeploymentTargetAccess(principal, target);
  if (!access) return null;
  const allowed =
    principal.kind === "credential"
      ? canDeploymentCredentialAccess(
          principal.scope,
          resource === "source" ? "read-source" : "submit",
        )
      : memberMayAccess(principal, access.role ?? "", "read-current-activation");
  return allowed ? access : null;
}

export async function handleLiveDeploymentRequest(request: Request): Promise<Response | null> {
  if (request.method !== "GET") return null;
  const parsed = requestTarget(new URL(request.url));
  if (!parsed) return null;
  if ("error" in parsed) {
    return jsonError(400, "HQ_LIVE_DEPLOYMENT_INVALID_TARGET", "The deployment target is invalid.");
  }

  const token = bearerToken(request);
  if (!token) {
    return jsonError(
      401,
      "HQ_LIVE_DEPLOYMENT_UNAUTHORIZED",
      "A deployment credential is required.",
    );
  }
  const principal = await cloudDeploymentAuthenticator.authenticate({ token });
  if (!principal) {
    return jsonError(
      401,
      "HQ_LIVE_DEPLOYMENT_UNAUTHORIZED",
      "The deployment credential is invalid or expired.",
    );
  }
  const access = await authorized(principal, parsed.target, parsed.resource);
  if (!access) {
    return jsonError(
      403,
      "HQ_LIVE_DEPLOYMENT_FORBIDDEN",
      parsed.resource === "source"
        ? "This credential cannot read deployed source. Run `hypequery login` again."
        : "This credential cannot access the deployment target.",
    );
  }

  // A CLI sign-in or management token is its member; a deploy key is no one's, and reads as before.
  const member =
    principal.kind !== "credential" || principal.cli
      ? { projectId: access.projectId, userId: principal.userId }
      : undefined;
  const readContract = async () =>
    member
      ? await readMemberContract(member, parsed.target)
      : await readActiveDeploymentContract(parsed.target);
  if (
    parsed.resource === "source" &&
    member &&
    !(await seesEveryDataset(member.projectId, member.userId))
  )
    return jsonError(403, "HQ_LIVE_DEPLOYMENT_FORBIDDEN", NEEDS_EVERY_DATASET);

  if (parsed.resource === "client-contract") {
    let deployment;
    try {
      deployment = (await readContract())?.deployment;
    } catch {
      return jsonError(
        500,
        "HQ_LIVE_DEPLOYMENT_INVALID",
        "The live deployment could not be verified.",
      );
    }
    if (!deployment) {
      return jsonError(
        404,
        "HQ_LIVE_DEPLOYMENT_NOT_FOUND",
        "No deployment is live for this target.",
      );
    }
    try {
      // `generate:client` verifies the hashes itself, so the canonical bytes are served.
      const prepared = cloudClientContract(deployment);
      return new Response(prepared.canonical, {
        headers: {
          ...NO_STORE,
          "Content-Type": "application/json",
          ETag: `"${prepared.contentHash}"`,
        },
      });
    } catch (error) {
      // A dataset the client format can't express (e.g. a field named `period`).
      return jsonError(
        422,
        "HQ_CLIENT_CONTRACT_UNAVAILABLE",
        error instanceof Error
          ? error.message
          : "The live release can't be exported as a client contract.",
      );
    }
  }

  if (parsed.resource === "endpoints") {
    try {
      const [active, endpointSlug] = await Promise.all([
        readContract(),
        endpointSlugForTarget(parsed.target),
      ]);
      if (!endpointSlug) throw new Error("Deployment endpoint was not provisioned.");
      return Response.json(
        createHostedEndpoints({
          origin: publicAppOrigin(request),
          endpointSlug,
          target: parsed.target,
          deployment: active?.deployment,
        }),
        { headers: NO_STORE },
      );
    } catch {
      return jsonError(
        500,
        "HQ_LIVE_DEPLOYMENT_INVALID",
        "The live deployment could not be verified.",
      );
    }
  }

  try {
    const snapshot = await readLiveDeployment(parsed.target, parsed.resource === "source");
    if (parsed.resource === "source") {
      if (!snapshot.active) {
        return jsonError(
          404,
          "HQ_LIVE_DEPLOYMENT_NOT_FOUND",
          "No deployment is live for this target.",
        );
      }
      if (!snapshot.active.source) {
        return jsonError(
          409,
          "HQ_LIVE_SOURCE_UNAVAILABLE",
          "The live deployment predates source snapshots. Deploy it again first.",
        );
      }
    }
    return Response.json(
      {
        kind: "hypequery-live-deployment",
        version: 1,
        ...snapshot,
        // RFC 0030: what a deploy to this target may use, present with or
        // without an active release.
        accepts: CLOUD_DEPLOYMENT_ACCEPTS,
      },
      { headers: NO_STORE },
    );
  } catch {
    return jsonError(
      500,
      "HQ_LIVE_DEPLOYMENT_INVALID",
      "The live deployment could not be verified.",
    );
  }
}
