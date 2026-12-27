import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { CloudSemanticExecutionPrincipal } from "@hypequery-app/execution-contract";
import { auth } from "@/auth";
import {
  resolveDeploymentTargetAccess,
  type CloudDeploymentTargetAccess,
} from "@/lib/control-plane/access";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import { authenticateEndUserRequest, refuseEndUserRequest } from "@/lib/end-user-auth/request";
import { authenticateGatewayCredential } from "@/lib/gateway-credentials/store";
import { resolveCredentialTenant } from "@/lib/gateway-credentials/tenant-authority";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { recordAccessRefusal } from "@/lib/request-logs/access-refusal-recorder";
import {
  tenantResolutionRefusal,
  type AccessRefusalCode,
} from "@/lib/request-logs/access-refusals";
import { gatewayLimiterIdentity } from "../limits/execution-limiter";
import { gatewayError, gatewayNotFound, parseTenantHeader, tenantInvalid } from "./rest-response";

/**
 * Who a REST gateway request runs as: a gateway credential, an embedded end
 * user, or a signed-in member's browser session. Each is its own security
 * boundary, so each stays its own function; only their result is shared.
 * Each answers with the caller, or the refusal to send.
 */

/** Who a request runs as once authenticated, and what the data path enforces for them. */
export interface ExecutionCaller {
  readonly principal: CloudSemanticExecutionPrincipal | null;
  readonly tenantId: string | undefined;
  /** Every customer (decision 0022). Only `handleMemberExecuteRequest` sets it. */
  readonly customers?: "all";
  readonly constraints: readonly EmbedConstraint[];
  /** An embedded end user's permission set: datasets outside it don't exist for them. */
  readonly allowedDatasets: ReadonlySet<string> | undefined;
  /** The same permission set's field lists, applied to the dataset a path serves. */
  readonly permissionDatasets: EmbedPermissionSetDatasets | undefined;
  readonly limiterIdentity: string;
  readonly fallbackLimiterIdentity: string | undefined;
  /** The project the caller was authenticated against. */
  readonly projectId: string;
  readonly actorKind: "session" | "credential";
  readonly actorId: string;
  readonly endUserSubject: string | undefined;
}

/** A member on a target they can reach: their live role, no scopes, their own limiter bucket. */
export function memberCaller(userId: string, access: CloudDeploymentTargetAccess) {
  return {
    principal: { subject: userId, roles: access.role ? [access.role] : [], scopes: [] },
    limiterIdentity: gatewayLimiterIdentity(access.projectId, { kind: "session", userId }),
    projectId: access.projectId,
    actorKind: "session",
    actorId: userId,
  } satisfies Partial<ExecutionCaller>;
}

/**
 * A gateway credential (`Bearer hqgw_…`; `token` is null when it is
 * malformed), bound to this target, with the tenant its policy lets it name.
 */
export async function credentialCaller(
  request: Request,
  path: readonly string[],
  target: ProtocolDeploymentReleaseTarget,
  token: string | null,
): Promise<ExecutionCaller | Response> {
  if (!token) {
    return gatewayError(
      401,
      "HQ_CLOUD_GATEWAY_UNAUTHENTICATED",
      "The gateway credential is invalid.",
      { "WWW-Authenticate": "Bearer" },
    );
  }
  const credential = await authenticateGatewayCredential(token, target);
  if (!credential) {
    return gatewayError(
      401,
      "HQ_CLOUD_GATEWAY_UNAUTHENTICATED",
      "The gateway credential is invalid or expired.",
      { "WWW-Authenticate": "Bearer" },
    );
  }
  // The key authenticated, so its project may see why it was refused.
  const refuseCredential = async (
    response: Response,
    code: AccessRefusalCode,
    refusedTenant: string | undefined,
  ) => {
    await recordAccessRefusal(
      {
        code,
        projectId: credential.projectId,
        credentialId: credential.credentialId,
        tenantId: refusedTenant ?? null,
      },
      { transport: "rest", method: request.method, path: `/${path.join("/")}` },
      response,
    );
    return response;
  };
  const asserted = parseTenantHeader(request);
  if (!asserted.ok)
    return refuseCredential(tenantInvalid(), "HQ_CLOUD_ACCESS_TENANT_ID_INVALID", undefined);
  const tenantResolution = resolveCredentialTenant(credential.tenantAuthority, asserted.tenantId);
  if (!tenantResolution.ok) {
    return refuseCredential(
      gatewayError(
        403,
        "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN",
        "This credential cannot select that tenant.",
      ),
      tenantResolutionRefusal(tenantResolution.reason),
      asserted.tenantId,
    );
  }
  // A customer the project disabled or removed is closed to its keys too. The
  // caller gets the answer it would for a tenant the key may not select.
  // Loaded on first use, so importing the gateway handler doesn't open the database.
  if (tenantResolution.tenantId !== undefined) {
    const { isTenantDisabled } = await import("@/lib/embed-access/disabled-tenant");
    if (await isTenantDisabled(credential.projectId, tenantResolution.tenantId)) {
      return refuseCredential(
        gatewayError(
          403,
          "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN",
          "This credential cannot select that tenant.",
        ),
        "HQ_CLOUD_ACCESS_TENANT_DISABLED",
        tenantResolution.tenantId,
      );
    }
  }
  return {
    principal: {
      subject: credential.credentialId,
      roles: credential.roles,
      scopes: credential.scopes,
    },
    tenantId: tenantResolution.tenantId,
    constraints: [],
    allowedDatasets: undefined,
    permissionDatasets: undefined,
    limiterIdentity: gatewayLimiterIdentity(credential.projectId, {
      kind: "credential",
      credentialId: credential.credentialId,
    }),
    fallbackLimiterIdentity: undefined,
    projectId: credential.projectId,
    actorKind: "credential",
    actorId: credential.credentialId,
    endUserSubject: undefined,
  };
}

/**
 * An embedded end user's token: their tenant, constraints and permission set.
 * Embedded chat answers from Published only (decision 0015 §5), so a draft
 * route has nothing for them.
 */
export async function endUserCaller(
  request: Request,
  path: readonly string[],
  target: ProtocolDeploymentReleaseTarget,
  draftId: string | undefined,
): Promise<ExecutionCaller | Response> {
  if (draftId) return gatewayNotFound();
  const embedded = await authenticateEndUserRequest(request, target);
  if (!embedded.ok) {
    return refuseEndUserRequest(embedded, request, { path: `/${path.join("/")}` });
  }
  return endUserExecutionCaller({
    projectId: embedded.credential.projectId,
    credentialId: embedded.credential.credentialId,
    subject: embedded.subject,
    tenantKey: embedded.tenantId,
    principal: embedded.principal,
    permission: embedded.permissionSet.datasets,
    constraints: embedded.constraints,
  });
}

/** An end user the app has authenticated, by token on REST or by MCP's own authorization. */
export interface AuthenticatedEndUser {
  readonly projectId: string;
  /** The server credential their token acts under. */
  readonly credentialId: string;
  readonly subject: string;
  readonly tenantKey: string;
  readonly principal: CloudSemanticExecutionPrincipal;
  readonly permission: EmbedPermissionSetDatasets;
  readonly constraints: readonly EmbedConstraint[];
}

/** How an end user's dataset request runs, whichever way they were authenticated. */
export function endUserExecutionCaller(endUser: AuthenticatedEndUser): ExecutionCaller {
  return {
    principal: endUser.principal,
    tenantId: endUser.tenantKey,
    constraints: endUser.constraints,
    // A dataset outside the permission set has no endpoint here; fields,
    // joins and constraints are enforced by the executor's data plane
    // (RFC 0019).
    allowedDatasets: new Set(Object.keys(endUser.permission)),
    permissionDatasets: endUser.permission,
    limiterIdentity: gatewayLimiterIdentity(endUser.projectId, {
      kind: "embed",
      credentialId: endUser.credentialId,
      subject: endUser.subject,
    }),
    fallbackLimiterIdentity: gatewayLimiterIdentity(endUser.projectId, {
      kind: "credential",
      credentialId: endUser.credentialId,
    }),
    projectId: endUser.projectId,
    // Logged as the credential the end user acts under, with the end user as
    // the ledger's pseudonym beside it: the subject itself is the
    // customer's identifier and stays out of request logs (decision 0015 §2).
    actorKind: "credential",
    actorId: endUser.credentialId,
    endUserSubject: endUser.subject,
  };
}

function isTrustedBrowserRequest(request: Request) {
  return isSameOriginRequest(request) || request.headers.get("sec-fetch-site") === "same-origin";
}

/** Browsers send at least one of these on a request to another site. */
function isBrowserRequest(request: Request) {
  return request.headers.has("origin") || request.headers.has("sec-fetch-site");
}

function unauthenticated(message: string) {
  return gatewayError(401, "HQ_CLOUD_GATEWAY_UNAUTHENTICATED", message, {
    "WWW-Authenticate": "Bearer",
  });
}

/**
 * A signed-in member's same-origin browser session, on a target they can
 * reach. Members who can create keys (and so could mint one naming any
 * customer) may name a customer, to test a customer-scoped API in the app.
 */
export async function sessionCaller(
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
): Promise<ExecutionCaller | Response> {
  if (!isTrustedBrowserRequest(request)) {
    // Not one of the app's own pages, so only a key could authenticate it. Say
    // that to a client that isn't a browser, or whose bearer token is no key.
    if (!isBrowserRequest(request) || /^Bearer\s/i.test(request.headers.get("authorization") ?? ""))
      return unauthenticated("Provide a valid API key as a bearer token.");
    return gatewayError(403, "HQ_CLOUD_GATEWAY_INVALID_ORIGIN", "Invalid request origin.");
  }
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return unauthenticated("Sign in or provide a gateway credential.");
  }
  const access = await resolveDeploymentTargetAccess(
    { kind: "session", userId: session.user.id },
    target,
  );
  if (!access) return gatewayNotFound();
  const asserted = parseTenantHeader(request);
  if (!asserted.ok) return tenantInvalid();
  if (asserted.tenantId !== undefined && (!access.role || !can(access.role, "credentials:manage")))
    return gatewayError(
      403,
      "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN",
      "Only members who can manage API keys can test as a customer.",
    );
  return {
    ...memberCaller(session.user.id, access),
    tenantId: asserted.tenantId,
    constraints: [],
    allowedDatasets: undefined,
    permissionDatasets: undefined,
    fallbackLimiterIdentity: undefined,
    endUserSubject: undefined,
  };
}
