import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { SYSTEM_ACTOR } from "@/lib/audit/events";
import {
  resolveEmbedPrincipal,
  type EmbedAuthentication,
  type EmbedAuthenticationDependencies,
} from "@/lib/embed-tokens/authenticate";
import { endpointSlugFromHost } from "@/lib/endpoints/customer-host";
import { CUSTOMER_MCP_PATH } from "@/lib/endpoints/customer-paths";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { isTenantMcpSecret } from "./tokens";

export interface TenantMcpAuthenticationDependencies extends EmbedAuthenticationDependencies {
  readonly authenticateToken?: typeof import("./grant-store").authenticateTenantMcpAccessToken;
  readonly touchGrant?: typeof import("./grant-store").touchTenantMcpGrant;
  readonly isTenantEnabled?: typeof import("@/lib/embed-access/store").isEmbedTenantEnabled;
  readonly revokeTenant?: typeof import("./grant-store").revokeTenantMcpGrantsForTenant;
}

/** Whether a bearer value is a tenant sign-in access token. */
export function isTenantMcpAccessToken(token: string): boolean {
  return isTenantMcpSecret("access", token);
}

/**
 * Resolves an `hqmcu_` token on `/mcp` into the same end-user principal a
 * customer JWT for that user would get: the grant's subject, tenant,
 * permission set and constraints, acting under the project's JWT issuer
 * credential, every one of them checked live. Only on the customer origin's
 * `/mcp`, the one resource these tokens are issued for.
 *
 * A tenant found disabled or removed ends its grants for good, so re-enabling
 * it later doesn't bring old connections back.
 */
export async function authenticateTenantMcpToken(
  token: string,
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
  dependencies: TenantMcpAuthenticationDependencies = {},
): Promise<EmbedAuthentication> {
  if (!isTenantMcpAccessToken(token)) return { ok: false, reason: "unauthenticated" };
  const url = new URL(request.url);
  if (!endpointSlugFromHost(url.host) || url.pathname !== CUSTOMER_MCP_PATH) {
    return { ok: false, reason: "unauthenticated" };
  }
  // Loaded on first use, so importing the MCP authorizer doesn't open the database.
  const grant = await (
    dependencies.authenticateToken ?? (await store()).authenticateTenantMcpAccessToken
  )(token, target, dependencies.now);
  if (!grant) return { ok: false, reason: "unauthenticated" };
  return resolveTenantMcpGrant(
    grant,
    target,
    request.headers.get("x-hypequery-tenant-id") ?? undefined,
    dependencies,
  );
}

const store = () => import("./grant-store");

type GrantIdentity = Pick<
  import("./grant-store").AuthenticatedTenantMcpGrant,
  "grantId" | "projectId" | "subject" | "tenantKey" | "permissionSetId" | "constraints"
> & { readonly credentialId: string };

/**
 * A live grant into the end-user principal it acts as: its subject, tenant,
 * permission set and constraints under the JWT issuer's credential, each
 * checked live exactly as a customer JWT's would be.
 *
 * A tenant found disabled or removed ends its grants for good, so re-enabling
 * it later doesn't bring old connections back.
 */
async function resolveTenantMcpGrant(
  grant: GrantIdentity,
  target: ProtocolDeploymentReleaseTarget,
  requestedTenant: string | undefined,
  dependencies: TenantMcpAuthenticationDependencies,
): Promise<EmbedAuthentication> {
  const outcome = await resolveEmbedPrincipal(
    {
      credentialId: grant.credentialId,
      subject: grant.subject,
      tenantId: grant.tenantKey,
      permissionSetId: grant.permissionSetId,
      constraints: grant.constraints,
      projectId: grant.projectId,
      tenantMcpGrantId: grant.grantId,
    },
    target,
    requestedTenant,
    // The tenant was registered at sign-in; a missing one is never re-added here.
    { ...dependencies, registerTenant: async () => undefined },
  );
  if (!outcome.ok) {
    if (outcome.reason === "tenant-forbidden") {
      const isTenantEnabled =
        dependencies.isTenantEnabled ??
        (await import("@/lib/embed-access/store")).isEmbedTenantEnabled;
      if (!(await isTenantEnabled(grant.projectId, grant.tenantKey))) {
        await (dependencies.revokeTenant ?? (await store()).revokeTenantMcpGrantsForTenant)(
          grant.projectId,
          grant.tenantKey,
          SYSTEM_ACTOR,
          "tenant-disabled",
        );
      }
    }
    return outcome;
  }
  await (dependencies.touchGrant ?? (await store()).touchTenantMcpGrant)(grant.grantId);
  // Request history names the grant, so Admins can recognise its user.
  return { ...outcome, tenantMcpGrantId: grant.grantId };
}

export interface AppTenantMcpAuthenticationDependencies extends Omit<
  TenantMcpAuthenticationDependencies,
  "authenticateToken"
> {
  readonly authenticateAppToken?: typeof import("./grant-store").authenticateAppTenantMcpAccessToken;
}

/**
 * An `hqmcu_` token on the hypequery app's `/mcp`, issued by a
 * customer's sign-in through the app. The project and tenant come from its
 * grant, never from the request: no header, path or tool argument can
 * choose either. Null when it isn't a live app grant.
 */
export async function authenticateAppTenantMcpToken(
  token: string,
  dependencies: AppTenantMcpAuthenticationDependencies = {},
): Promise<AppTenantMcpAuthentication> {
  if (!isTenantMcpAccessToken(token)) return { ok: false, reason: "unauthenticated" };
  const grant = await (
    dependencies.authenticateAppToken ?? (await store()).authenticateAppTenantMcpAccessToken
  )(token, dependencies.now);
  if (!grant) return { ok: false, reason: "unauthenticated" };
  const target = projectProtocolTarget(grant.protocolName);
  const authentication = await resolveTenantMcpGrant(grant, target, undefined, dependencies);
  return authentication.ok ? { ...authentication, target } : authentication;
}

/** An app grant's end user, with the project target its grant binds. */
export type AppTenantMcpAuthentication =
  | (Extract<EmbedAuthentication, { ok: true }> & {
      readonly target: ProtocolDeploymentReleaseTarget;
    })
  | Extract<EmbedAuthentication, { ok: false }>;
