import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { CloudSemanticExecutionPrincipal } from "@hypequery-app/execution-contract";
import {
  readLiveServerCredential,
  type AuthenticatedGatewayCredential,
} from "@/lib/gateway-credentials/store";
import { resolveClaimsTenant } from "@/lib/gateway-credentials/tenant-authority";
import type {
  diagnoseEmbedGrantMiss,
  EmbedGrant,
  readEmbedGrant,
  registerTenantOnFirstUse,
} from "@/lib/embed-access/store";
import type { findServerCredentialProject } from "@/lib/gateway-credentials/store";
import {
  tenantResolutionRefusal,
  type AccessRefusal,
  type AccessRefusalCode,
} from "@/lib/request-logs/access-refusals";
import type { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { expandPermissionDatasets } from "@/lib/embed-access/expand-permission-datasets";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import type { EmbedConstraint } from "./constraints";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import { verifyEmbedTokenWithReason } from "./token";
import { TENANT_ID } from "@/lib/id-patterns";

export type EmbedAuthentication =
  | {
      readonly ok: true;
      readonly credential: AuthenticatedGatewayCredential;
      readonly principal: CloudSemanticExecutionPrincipal;
      readonly subject: string;
      readonly tenantId: string;
      /** Its datasets are concrete: a stored `"*"` is expanded. */
      readonly permissionSet: Omit<EmbedGrant["permissionSet"], "datasets"> & {
        readonly datasets: EmbedPermissionSetDatasets;
      };
      readonly constraints: readonly EmbedConstraint[];
      /** Set for a tenant MCP sign-in: the grant the token belongs to. */
      readonly tenantMcpGrantId?: string;
    }
  | {
      readonly ok: false;
      /** What the caller is told: deliberately coarse, the same for every cause. */
      readonly reason: "unauthenticated" | "tenant-forbidden" | "not-configured";
      /**
       * The specific cause, for the owning project's request history only.
       *Absent when the request didn't prove which project it is for.
       */
      readonly refusal?: AccessRefusal;
    };

export interface EmbedAuthenticationDependencies {
  readonly readCredential?: typeof readLiveServerCredential;
  readonly readGrant?: typeof readEmbedGrant;
  readonly registerTenant?: typeof registerTenantOnFirstUse;
  /** The live release, read only to expand a set covering every dataset. */
  readonly readContract?: typeof readActiveDeploymentContract;
  /** Names a refusal's cause; only called once a request is refused. */
  readonly diagnoseGrantMiss?: typeof diagnoseEmbedGrantMiss;
  readonly findCredentialProject?: typeof findServerCredentialProject;
  readonly now?: Date;
}

/** What a verified end-user token says, whoever signed it. */
export interface EmbedClaims {
  /** The server credential the token acts under; its live state bounds it. */
  readonly credentialId: string;
  readonly subject: string;
  readonly tenantId: string;
  readonly permissionSetId: string;
  readonly constraints: readonly EmbedConstraint[];
  /** The project the token was verified for, when the verifier knows it. */
  readonly projectId?: string;
  readonly tenantMcpGrantId?: string;
}

/**
 * Resolves verified end-user claims into the principal and tenant a query runs
 * as. Shared by hypequery-minted tokens and customer JWTs (decision 0015 §1),
 * so both reach exactly the same principal.
 *
 * The claims say who the end user is and which tenant was vouched for. Roles,
 * scopes and whether that tenant is still allowed come from the credential's
 * live row, and the tenant and permission set from the live registry, so a
 * token can never do more than its credential and registry allow now.
 */
export async function resolveEmbedPrincipal(
  claims: EmbedClaims,
  target: ProtocolDeploymentReleaseTarget,
  assertedTenant: string | undefined,
  dependencies: EmbedAuthenticationDependencies = {},
): Promise<EmbedAuthentication> {
  const now = dependencies.now ?? new Date();
  const readCredential = dependencies.readCredential ?? readLiveServerCredential;
  const refusalFor = (code: AccessRefusalCode, projectId: string): AccessRefusal => ({
    code,
    projectId,
    credentialId: claims.credentialId,
    tenantId: TENANT_ID.test(claims.tenantId) ? claims.tenantId : null,
    subject: claims.subject,
    tenantMcpGrantId: claims.tenantMcpGrantId ?? null,
  });
  const credential = await readCredential(claims.credentialId, target, now);
  if (!credential) {
    const findCredentialProject =
      dependencies.findCredentialProject ??
      (async (...args: Parameters<typeof findServerCredentialProject>) =>
        (await import("@/lib/gateway-credentials/store")).findServerCredentialProject(...args));
    const projectId =
      claims.projectId ?? (await findCredentialProject(claims.credentialId, target));
    return projectId === null
      ? { ok: false, reason: "unauthenticated" }
      : {
          ok: false,
          reason: "unauthenticated",
          refusal: refusalFor("HQ_CLOUD_ACCESS_CREDENTIAL_REVOKED", projectId),
        };
  }

  const tenant = resolveClaimsTenant(claims.tenantId, credential.tenantAuthority, assertedTenant);
  if (!tenant.ok || tenant.tenantId === undefined) {
    const code: AccessRefusalCode =
      assertedTenant !== undefined && assertedTenant !== claims.tenantId
        ? "HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH"
        : !TENANT_ID.test(claims.tenantId)
          ? "HQ_CLOUD_ACCESS_TENANT_ID_INVALID"
          : tenantResolutionRefusal(tenant.ok ? "missing" : tenant.reason);
    return {
      ok: false,
      reason: "tenant-forbidden",
      refusal: refusalFor(code, credential.projectId),
    };
  }

  // A disabled or removed tenant, or a deleted permission set, ends the token
  // on its next request rather than when it expires.
  // Loaded on first use, so importing the gateway handler doesn't open the database.
  const readGrant =
    dependencies.readGrant ??
    (async (...args: Parameters<typeof readEmbedGrant>) =>
      (await import("@/lib/embed-access/store")).readEmbedGrant(...args));
  const tenantId = tenant.tenantId;
  const grantOf = () => readGrant(credential.projectId, tenantId, claims.permissionSetId);
  let grant = await grantOf();
  if (!grant) {
    // The credential's authority already allowed this tenant; an unknown one is
    // registered on first use unless the project lists customers.
    // Only on a miss, so known tenants cost one read per request.
    const registerTenant =
      dependencies.registerTenant ??
      (async (...args: Parameters<typeof registerTenantOnFirstUse>) =>
        (await import("@/lib/embed-access/store")).registerTenantOnFirstUse(...args));
    await registerTenant(credential.projectId, tenantId, claims.permissionSetId);
    grant = await grantOf();
  }
  if (!grant) {
    const diagnoseGrantMiss =
      dependencies.diagnoseGrantMiss ??
      (async (...args: Parameters<typeof diagnoseEmbedGrantMiss>) =>
        (await import("@/lib/embed-access/store")).diagnoseEmbedGrantMiss(...args));
    return {
      ok: false,
      reason: "tenant-forbidden",
      refusal: refusalFor(
        await diagnoseGrantMiss(credential.projectId, tenantId, claims.permissionSetId),
        credential.projectId,
      ),
    };
  }
  const readContract =
    dependencies.readContract ??
    (async (...args: Parameters<typeof readActiveDeploymentContract>) =>
      (await import("@/lib/control-plane/active-contract")).readActiveDeploymentContract(...args));
  const datasets = expandPermissionDatasets(
    grant.permissionSet.datasets,
    grant.permissionSet.datasets === "*" ? (await readContract(target))?.deployment : undefined,
  );

  return {
    ok: true,
    credential,
    principal: {
      // Distinct from the credential's own subject, so the data plane and logs
      // never mistake an end user for the customer's backend.
      subject: `embed:${credential.credentialId}:${claims.subject}`,
      roles: credential.roles,
      scopes: credential.scopes,
    },
    subject: claims.subject,
    tenantId: tenant.tenantId,
    permissionSet: { ...grant.permissionSet, datasets },
    constraints: claims.constraints,
  };
}

/** Resolves a hypequery-minted embed token. */
export async function authenticateEmbedToken(
  token: string,
  target: ProtocolDeploymentReleaseTarget,
  keys: EmbedSigningKeys | null,
  assertedTenant: string | undefined,
  dependencies: EmbedAuthenticationDependencies = {},
): Promise<EmbedAuthentication> {
  if (!keys) return { ok: false, reason: "not-configured" };
  const verified = await verifyEmbedTokenWithReason(
    token,
    target,
    keys,
    dependencies.now ?? new Date(),
  );
  if (verified.ok)
    return resolveEmbedPrincipal(verified.claims, target, assertedTenant, dependencies);
  const refused = verified.refusal;
  if (!refused) return { ok: false, reason: "unauthenticated" };
  // Signed by the app for this target; attributed to the project its key is in.
  const findCredentialProject =
    dependencies.findCredentialProject ??
    (async (...args: Parameters<typeof findServerCredentialProject>) =>
      (await import("@/lib/gateway-credentials/store")).findServerCredentialProject(...args));
  const projectId = await findCredentialProject(refused.credentialId, target);
  return projectId === null
    ? { ok: false, reason: "unauthenticated" }
    : {
        ok: false,
        reason: "unauthenticated",
        refusal: {
          code: refused.code,
          projectId,
          credentialId: refused.credentialId,
          tenantId: refused.tenantId,
          subject: refused.subject,
        },
      };
}
