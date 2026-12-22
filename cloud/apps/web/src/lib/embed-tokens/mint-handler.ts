import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { z } from "zod";
import { serverEnvironment } from "@/lib/config/server-environment";
import { authenticateGatewayCredential } from "@/lib/gateway-credentials/store";
import { resolveCredentialTenant } from "@/lib/gateway-credentials/tenant-authority";
import { extractGatewayBearerToken } from "@/lib/gateway-credentials/token";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { embedPermissionSetNameSchema } from "@/lib/embed-access/schemas";
import {
  findEmbedPermissionSetByName,
  isEmbedTenantEnabled,
  registerTenantOnFirstUse,
} from "@/lib/embed-access/store";
import { embedConstraintsSchema } from "./constraints";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import {
  EMBED_TOKEN_DEFAULT_TTL_SECONDS,
  EMBED_TOKEN_MAX_TTL_SECONDS,
  EMBED_TOKEN_MIN_TTL_SECONDS,
  embedSubjectSchema,
  embedTenantSchema,
  isEmbedToken,
  signEmbedToken,
} from "./token";

const MAX_BODY_BYTES = 16 * 1024;
const noStore = { "Cache-Control": "no-store" };

const mintRequestSchema = z
  .object({
    subject: embedSubjectSchema,
    tenantId: embedTenantSchema.optional(),
    permissionSet: embedPermissionSetNameSchema,
    constraints: embedConstraintsSchema.optional(),
    ttlSeconds: z
      .number()
      .int()
      .min(EMBED_TOKEN_MIN_TTL_SECONDS)
      .max(EMBED_TOKEN_MAX_TTL_SECONDS)
      .optional(),
  })
  .strict();

function error(status: number, code: string, message: string, headers: HeadersInit = {}) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { ...noStore, ...Object.fromEntries(new Headers(headers)) } },
  );
}

export interface EmbedMintDependencies {
  readonly keys?: EmbedSigningKeys | null;
  readonly authenticate?: typeof authenticateGatewayCredential;
  readonly findPermissionSet?: typeof findEmbedPermissionSetByName;
  readonly isTenantEnabled?: typeof isEmbedTenantEnabled;
  readonly registerTenant?: typeof registerTenantOnFirstUse;
  readonly now?: Date;
}

/**
 * Mints an end-user embed token for the customer's backend (decision 0015 §1).
 *
 * Only a server credential may mint, and only for a tenant it may itself
 * serve. The token is narrower than the credential: one subject, one tenant,
 * optional constraints, at most fifteen minutes.
 */
export async function handleEmbedTokenRequest(
  request: Request,
  /** The live gateway target the URL names (`liveGatewayTarget`). */
  requestedTarget: ProtocolDeploymentReleaseTarget,
  dependencies: EmbedMintDependencies = {},
): Promise<Response> {
  if (request.method !== "POST") {
    return error(405, "HQ_CLOUD_METHOD_NOT_ALLOWED", "Use POST to mint an embed token.", {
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
  const credential = token ? await authenticate(token, target, dependencies.now) : null;
  if (!credential) {
    return error(
      401,
      "HQ_CLOUD_GATEWAY_UNAUTHENTICATED",
      "A valid server credential is required to mint embed tokens.",
      { "WWW-Authenticate": "Bearer" },
    );
  }
  if (credential.kind !== "server") {
    return error(
      403,
      "HQ_CLOUD_EMBED_CREDENTIAL_FORBIDDEN",
      "Only server credentials can mint embed tokens.",
    );
  }

  const keys =
    dependencies.keys === undefined ? serverEnvironment().embedSigningKeys : dependencies.keys;
  if (!keys) {
    return error(
      503,
      "HQ_CLOUD_EMBED_NOT_CONFIGURED",
      "Embedded chat is not configured for this deployment.",
    );
  }

  // Not rate limited on the credential's query bucket: every active end user
  // refreshes a token every few minutes, and that must not spend the
  // allowance their queries need. Minting is two indexed reads and a signature.
  return mint(request, target, credential, keys, dependencies);
}

async function mint(
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
  credential: NonNullable<Awaited<ReturnType<typeof authenticateGatewayCredential>>>,
  keys: EmbedSigningKeys,
  dependencies: EmbedMintDependencies,
): Promise<Response> {
  let body: unknown;
  try {
    body = JSON.parse(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch (cause) {
    return cause instanceof RequestBodyTooLargeError
      ? error(413, "HQ_CLOUD_EMBED_BODY_TOO_LARGE", "The request body is too large.")
      : error(400, "HQ_CLOUD_EMBED_REQUEST_INVALID", "The request body is not valid JSON.");
  }
  const parsed = mintRequestSchema.safeParse(body);
  if (!parsed.success) {
    return error(
      400,
      "HQ_CLOUD_EMBED_REQUEST_INVALID",
      "Send a subject, a permissionSet, an optional tenantId, optional constraints and an optional ttlSeconds.",
    );
  }

  const tenant = resolveCredentialTenant(credential.tenantAuthority, parsed.data.tenantId);
  if (!tenant.ok) {
    return tenant.reason === "missing"
      ? error(400, "HQ_CLOUD_EMBED_TENANT_REQUIRED", "Name the end user's tenant in tenantId.")
      : error(
          403,
          "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN",
          "This credential cannot select that tenant.",
        );
  }
  if (tenant.tenantId === undefined) {
    // A trusted-server credential with no tenant named: embed tokens always
    // carry exactly one tenant.
    return error(400, "HQ_CLOUD_EMBED_TENANT_REQUIRED", "Name the end user's tenant in tenantId.");
  }

  const findPermissionSet = dependencies.findPermissionSet ?? findEmbedPermissionSetByName;
  const permissionSet = await findPermissionSet(credential.projectId, parsed.data.permissionSet);
  if (!permissionSet) {
    return error(
      400,
      "HQ_CLOUD_EMBED_PERMISSION_SET_UNKNOWN",
      "No permission set has that name in this project.",
    );
  }
  const isTenantEnabled = dependencies.isTenantEnabled ?? isEmbedTenantEnabled;
  let enabled = await isTenantEnabled(credential.projectId, tenant.tenantId);
  if (!enabled) {
    // Within the credential's authority, a new customer is registered on first
    // use, once the request is otherwise valid.
    await (dependencies.registerTenant ?? registerTenantOnFirstUse)(
      credential.projectId,
      tenant.tenantId,
      permissionSet.id,
    );
    enabled = await isTenantEnabled(credential.projectId, tenant.tenantId);
  }
  if (!enabled) {
    return error(
      403,
      "HQ_CLOUD_EMBED_TENANT_UNKNOWN",
      "This tenant is disabled, or this project only accepts registered customers: register or enable it first.",
    );
  }

  const ttlSeconds = parsed.data.ttlSeconds ?? EMBED_TOKEN_DEFAULT_TTL_SECONDS;
  const minted = await signEmbedToken(
    {
      credentialId: credential.credentialId,
      target,
      subject: parsed.data.subject,
      tenantId: tenant.tenantId,
      permissionSetId: permissionSet.id,
      constraints: parsed.data.constraints ?? [],
    },
    keys,
    { ttlSeconds, ...(dependencies.now ? { now: dependencies.now } : {}) },
  );
  // The gateway refuses oversized bearer tokens, so never hand one out.
  if (!isEmbedToken(minted.token)) {
    return error(
      400,
      "HQ_CLOUD_EMBED_TOKEN_TOO_LARGE",
      "The constraints are too large for one token. Use fewer or shorter values.",
    );
  }
  return Response.json(
    {
      token: minted.token,
      tokenType: "Bearer",
      expiresAt: minted.expiresAt.toISOString(),
      expiresIn: ttlSeconds,
    },
    { status: 201, headers: noStore },
  );
}
