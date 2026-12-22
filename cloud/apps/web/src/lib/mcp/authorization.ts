import { TokenVerificationUnavailableError } from "@/lib/mcp-oauth/introspection";
import { TENANT_ID } from "@/lib/id-patterns";
import type { DeploymentDataPlanePrincipal } from "@hypequery/deployment";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import type { authenticateGatewayCredential } from "@/lib/gateway-credentials/store";
import { isGatewayCredentialToken } from "@/lib/gateway-credentials/token";
import { resolveCredentialTenant } from "@/lib/gateway-credentials/tenant-authority";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { endpointSlugFromHost } from "@/lib/endpoints/customer-host";
import { mcpResourceIdentifier } from "@/lib/endpoints/protected-resource";
import { isDraftMcpPath } from "@/lib/mcp-oauth/resource";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import type { authenticateEndUserRequest } from "@/lib/end-user-auth/request";
import {
  tenantResolutionRefusal,
  type AccessRefusal,
  type AccessRefusalCode,
} from "@/lib/request-logs/access-refusals";

export type McpActor =
  | { readonly kind: "credential"; readonly credentialId: string }
  | { readonly kind: "session"; readonly userId: string };

/**
 * The customer's own user behind a minted or customer-issued token.
 * Their permission set narrows what MCP offers, and their constraints are
 * added to every query, as on REST.
 */
export interface McpEndUser {
  /** The customer's identifier for the user. Never logged or stored as is. */
  readonly subject: string;
  /** Its model tier and message limits apply to `ask`. */
  readonly permissionSetId: string;
  readonly permission: EmbedPermissionSetDatasets;
  readonly constraints: readonly EmbedConstraint[];
  /** The tenant MCP grant a sign-in token belongs to, logged with its requests. */
  readonly tenantMcpGrantId?: string;
}

export interface McpPrincipalContext {
  /** Handed to the executor and to the deployment data plane. */
  readonly principal: DeploymentDataPlanePrincipal;
  readonly projectId: string;
  readonly actor: McpActor;
  readonly tenantId?: string;
  /**
   * The signed-in user the request is made for: the approver of an OAuth grant,
   * or the app session's user. Their per-user MCP limits apply. Absent
   * for API keys, which act for no user.
   */
  readonly user?: { readonly userId: string };
  /** Set for an end-user token; `actor` is then the credential it acts under. */
  readonly endUser?: McpEndUser;
  /**
   * How a caller with no tenant could get one: an API key sends the
   * tenant header; an OAuth connection is approved again for a customer.
   */
  readonly tenantRemedy?: McpTenantRemedy;
  /**
   * A member who reads tenant-scoped datasets across every customer (decision
   * 0022). Set only by the member connector, for a member holding
   * `data:all-customers`; never with a tenant or an end user.
   */
  readonly allCustomers?: boolean;
}

export type McpTenantRemedy = "header" | "consent";

/**
 * Why a request was refused, in the vocabulary the route turns into a status.
 *
 * `unknown-target` covers both a target that does not exist and one this caller
 * may not see. Distinguishing them would let an unauthenticated client map
 * which projects an app account owns.
 */
export type McpAuthorizationFailure =
  | "invalid-credential"
  /** The token couldn't be checked just now; it may be fine (503, retry). */
  | "verification-unavailable"
  | "unauthenticated"
  | "untrusted-origin"
  | "missing-scope"
  | "tenant-forbidden"
  | "unknown-target";

export type McpAuthorizationOutcome =
  | { readonly ok: true; readonly context: McpPrincipalContext }
  | {
      readonly ok: false;
      readonly reason: McpAuthorizationFailure;
      /**
       * The specific cause, recorded only in the owning project's history;
       *the caller's refusal is the same whatever it says.
       */
      readonly refusal?: AccessRefusal;
    };

export interface McpAuthorizationDependencies {
  readonly authenticateCredential?: typeof authenticateGatewayCredential;
  readonly authenticateOAuthCredential?: typeof import("@/lib/mcp-oauth/provider-verification").authenticateMcpOAuthAccessToken;
  readonly getSession?: (headers: Headers) => Promise<{ user?: { id: string } } | null>;
  readonly authenticateEndUser?: typeof authenticateEndUserRequest;
  readonly authenticateTenantMcp?: typeof import("@/lib/tenant-mcp/authenticate").authenticateTenantMcpToken;
  readonly resolveAccess?: typeof resolveDeploymentTargetAccess;
  readonly isTenantDisabled?: typeof import("@/lib/embed-access/disabled-tenant").isTenantDisabled;
}

/** An authenticated end user (embed token, customer JWT or tenant sign-in) as an MCP principal. */
export function endUserOutcome(
  embedded: Awaited<ReturnType<typeof authenticateEndUserRequest>>,
): McpAuthorizationOutcome {
  if (!embedded.ok) {
    return {
      ok: false,
      reason: embedded.reason === "tenant-forbidden" ? "tenant-forbidden" : "invalid-credential",
      ...(embedded.refusal ? { refusal: embedded.refusal } : {}),
    };
  }
  return {
    ok: true,
    context: {
      principal: embedded.principal,
      projectId: embedded.credential.projectId,
      actor: { kind: "credential", credentialId: embedded.credential.credentialId },
      tenantId: embedded.tenantId,
      endUser: {
        subject: embedded.subject,
        permissionSetId: embedded.permissionSet.id,
        permission: embedded.permissionSet.datasets,
        constraints: embedded.constraints,
        ...(embedded.tenantMcpGrantId === undefined
          ? {}
          : { tenantMcpGrantId: embedded.tenantMcpGrantId }),
      },
    },
  };
}

/** A browser request the app UI itself made, rather than a page linking to it. */
function isTrustedBrowserRequest(request: Request): boolean {
  return isSameOriginRequest(request) || request.headers.get("sec-fetch-site") === "same-origin";
}

function hasScope(scopes: readonly string[], required: string): boolean {
  return scopes.includes(required);
}

/**
 * Resolves the caller into a deployment principal bound to one target.
 *
 * Two actors reach this endpoint. A scoped API token is how an MCP client
 * authenticates: it carries no cookie, so no origin rule applies to it, and the
 * credential store binds it to a single project. A browser
 * session is how the app UI reaches its own endpoint, and it must be
 * same-origin, because a cookie is attached by the browser whether or not the
 * page sending the request is ours.
 */
export async function authorizeMcpRequest(
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
  dependencies: McpAuthorizationDependencies = {},
): Promise<McpAuthorizationOutcome> {
  // Imported where they are used, not at module scope: the session and
  // credential stores both read the validated server environment on load, and
  // deciding whether a header is well formed should not require a database.
  const authenticateCredential =
    dependencies.authenticateCredential ??
    (async (...args) =>
      (await import("@/lib/gateway-credentials/store")).authenticateGatewayCredential(...args));
  const authenticateOAuthCredential =
    dependencies.authenticateOAuthCredential ??
    (async (...args) =>
      (await import("@/lib/mcp-oauth/provider-verification")).authenticateMcpOAuthAccessToken(
        ...args,
      ));
  const getSession =
    dependencies.getSession ??
    (async (headers: Headers) => (await import("@/auth")).auth.api.getSession({ headers }));
  const authenticateEndUser =
    dependencies.authenticateEndUser ??
    (async (...args) =>
      (await import("@/lib/end-user-auth/request")).authenticateEndUserRequest(...args));
  const authenticateTenantMcp =
    dependencies.authenticateTenantMcp ??
    (async (...args) =>
      (await import("@/lib/tenant-mcp/authenticate")).authenticateTenantMcpToken(...args));
  const resolveAccess =
    dependencies.resolveAccess ??
    (async (...args) =>
      (await import("@/lib/control-plane/access")).resolveDeploymentTargetAccess(...args));
  const isTenantDisabled =
    dependencies.isTenantDisabled ??
    (async (...args) =>
      (await import("@/lib/embed-access/disabled-tenant")).isTenantDisabled(...args));

  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const token = /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1] ?? null;
    if (token === null) return { ok: false, reason: "invalid-credential" };

    // An end user's token: the tenant and permission set come from it, not
    // from a header, and no scope is needed. A tenant sign-in token
    // resolves to the same end user through its grant.
    if (/^(hqemb_|eyJ|hqmcu_)/.test(token)) {
      const embedded = token.startsWith("hqmcu_")
        ? await authenticateTenantMcp(token, request, target)
        : await authenticateEndUser(request, target);
      return endUserOutcome(embedded);
    }

    // The store matches the token against this project, so a
    // credential minted for another target cannot authenticate here at all.
    const url = new URL(request.url);
    // A token is for one endpoint. On the app's origin that is the live one
    // unless the path is a draft's, named as its metadata advertises it.
    const requestedResource = endpointSlugFromHost(url.host)
      ? `${url.origin}${url.pathname}`
      : isDraftMcpPath(url.pathname)
        ? mcpResourceIdentifier(url.pathname)
        : undefined;
    const credential = isGatewayCredentialToken(token)
      ? await authenticateCredential(token, target)
      : token.startsWith("hqmcp_")
        ? await authenticateOAuthCredential(token, target, requestedResource).catch(
            (error: unknown) => {
              if (error instanceof TokenVerificationUnavailableError) return "unavailable" as const;
              throw error;
            },
          )
        : null;
    if (credential === "unavailable") return { ok: false, reason: "verification-unavailable" };
    if (!credential) return { ok: false, reason: "invalid-credential" };
    if (!hasScope(credential.scopes, MCP_REQUIRED_SCOPE)) {
      return { ok: false, reason: "missing-scope" };
    }
    const refused = (code: AccessRefusalCode, tenantId: string | null) =>
      ({
        ok: false,
        reason: "tenant-forbidden",
        refusal: {
          code,
          projectId: credential.projectId,
          credentialId: credential.credentialId,
          tenantId,
        },
      }) as const;
    const assertedTenant = request.headers.get("x-hypequery-tenant-id");
    if (assertedTenant !== null && !TENANT_ID.test(assertedTenant)) {
      return refused("HQ_CLOUD_ACCESS_TENANT_ID_INVALID", null);
    }
    const tenant = resolveCredentialTenant(credential.tenantAuthority, assertedTenant ?? undefined);
    if (!tenant.ok) return refused(tenantResolutionRefusal(tenant.reason), assertedTenant);
    // A customer the project disabled or removed is closed to its keys and
    // approved connections too, not only to its end users.
    if (
      tenant.tenantId !== undefined &&
      (await isTenantDisabled(credential.projectId, tenant.tenantId))
    ) {
      return refused("HQ_CLOUD_ACCESS_TENANT_DISABLED", tenant.tenantId);
    }

    return {
      ok: true,
      context: {
        principal: {
          subject: credential.credentialId,
          roles: credential.roles,
          scopes: credential.scopes,
        },
        projectId: credential.projectId,
        actor: { kind: "credential", credentialId: credential.credentialId },
        ...(credential.kind === "oauth" && credential.userId !== undefined
          ? { user: { userId: credential.userId } }
          : {}),
        ...(tenant.tenantId === undefined
          ? { tenantRemedy: credential.kind === "oauth" ? "consent" : "header" }
          : { tenantId: tenant.tenantId }),
      },
    };
  }

  if (!isTrustedBrowserRequest(request)) {
    return { ok: false, reason: "untrusted-origin" };
  }

  const session = await getSession(request.headers);
  if (!session?.user) return { ok: false, reason: "unauthenticated" };

  const access = await resolveAccess({ kind: "session", userId: session.user.id }, target);
  if (!access) return { ok: false, reason: "unknown-target" };

  return {
    ok: true,
    context: {
      // A signed-in operator gets no roles or scopes of its own here. Anything
      // a dataset's endpoint policy requires must be granted deliberately, not
      // inherited from being able to open the app UI.
      principal: { subject: session.user.id, roles: [], scopes: [] },
      projectId: access.projectId,
      actor: { kind: "session", userId: session.user.id },
      user: { userId: session.user.id },
    },
  };
}
