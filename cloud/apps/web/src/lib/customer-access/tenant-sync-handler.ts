import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { apiKeyActor } from "@/lib/audit/events";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { authenticateGatewayCredential } from "@/lib/gateway-credentials/store";
import { extractGatewayBearerToken } from "@/lib/gateway-credentials/token";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { acquireCredentialPermit } from "@/lib/limits/credential-permit";
import type { GatewayExecutionLimiter } from "@/lib/limits/shared-limiter";
import { embedTenantSyncSchema, MAX_TENANTS_PER_SYNC } from "../embed-access/schemas";
import { syncTenants } from "./tenant-service";

const MAX_BODY_BYTES = 512 * 1024;
const noStore = { "Cache-Control": "no-store" };

function error(status: number, code: string, message: string, headers: HeadersInit = {}) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { ...noStore, ...Object.fromEntries(new Headers(headers)) } },
  );
}

export interface EmbedTenantSyncDependencies {
  readonly authenticate?: typeof authenticateGatewayCredential;
  readonly sync?: typeof syncTenants;
  readonly limiter?: GatewayExecutionLimiter;
}

/**
 * Upserts tenants for embedded chat from the customer's backend (decision
 * 0015 §2), so its own customer list and hypequery's registry stay in step.
 *
 * Server credentials only. A credential bound to tenants may only register
 * those; a trusted backend may register any.
 */
export async function handleEmbedTenantSyncRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  dependencies: EmbedTenantSyncDependencies = {},
): Promise<Response> {
  if (request.method !== "POST") {
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Use POST to sync tenants.", {
      Allow: "POST",
    });
  }
  let target: ProtocolDeploymentReleaseTarget;
  try {
    const protocolName = protocolNameOfTarget(requestedTarget);
    if (protocolName === null) throw new Error("Not a project target.");
    target = projectProtocolTarget(protocolName);
  } catch {
    return error(404, "HQ_CLOUD_GATEWAY_NOT_FOUND", "Gateway resource not found.");
  }

  const token = extractGatewayBearerToken(request.headers.get("authorization"));
  const authenticate = dependencies.authenticate ?? authenticateGatewayCredential;
  const credential = token ? await authenticate(token, target) : null;
  if (!credential) {
    return error(
      401,
      "HQ_CLOUD_GATEWAY_UNAUTHENTICATED",
      "A valid server credential is required to sync tenants.",
      { "WWW-Authenticate": "Bearer" },
    );
  }
  if (credential.kind !== "server") {
    return error(
      403,
      "HQ_CLOUD_EMBED_CREDENTIAL_FORBIDDEN",
      "Only server credentials can sync tenants.",
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch (cause) {
    return cause instanceof RequestBodyTooLargeError
      ? error(413, "HQ_CLOUD_EMBED_BODY_TOO_LARGE", "The request body is too large.")
      : error(400, "HQ_CLOUD_EMBED_REQUEST_INVALID", "The request body is not valid JSON.");
  }
  const parsed = embedTenantSyncSchema.safeParse(body);
  if (!parsed.success) {
    return error(
      400,
      "HQ_CLOUD_EMBED_REQUEST_INVALID",
      `Send { tenants: [{ id, name, enabled? }] } with 1–${MAX_TENANTS_PER_SYNC} unique tenants.`,
    );
  }

  const authority = credential.tenantAuthority;
  if (
    authority.kind === "bound" &&
    parsed.data.tenants.some((tenant) => !authority.tenants.includes(tenant.id))
  ) {
    return error(
      403,
      "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN",
      "This credential can only register the tenants it may serve.",
    );
  }

  const permit = await acquireCredentialPermit(credential, dependencies.limiter);
  if (permit instanceof Response) return permit;
  try {
    const sync = dependencies.sync ?? syncTenants;
    const counts = await sync(
      credential.projectId,
      parsed.data.tenants,
      apiKeyActor(credential.credentialId),
    );
    return Response.json(counts, { headers: noStore });
  } finally {
    permit.release();
  }
}
