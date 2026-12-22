import { TENANT_ID } from "@/lib/id-patterns";

export type TenantAuthority =
  | { readonly kind: "trusted-server" }
  | { readonly kind: "bound"; readonly tenants: readonly string[] }
  /**
   * No customer at all: an MCP OAuth grant approved for internal data
   * only. It reaches datasets without a tenant key and can name no tenant.
   */
  | { readonly kind: "internal" };

/** What a stored gateway credential may carry; `internal` exists only on OAuth grants. */
export type StoredTenantAuthority = Exclude<TenantAuthority, { readonly kind: "internal" }>;

export type TenantResolution =
  | { readonly ok: true; readonly tenantId: string | undefined }
  | { readonly ok: false; readonly reason: "missing" | "forbidden" | "invalid-policy" };

/** Credential policy is read from authoritative storage on every request. */
export function resolveCredentialTenant(
  authority: TenantAuthority,
  assertedTenant: string | undefined,
): TenantResolution {
  if (authority.kind === "trusted-server") {
    return { ok: true, tenantId: assertedTenant };
  }
  if (authority.kind === "internal") {
    return assertedTenant === undefined
      ? { ok: true, tenantId: undefined }
      : { ok: false, reason: "forbidden" };
  }
  if (
    authority?.kind !== "bound" ||
    !Array.isArray(authority.tenants) ||
    authority.tenants.length === 0 ||
    authority.tenants.length > 32 ||
    authority.tenants.some((tenant) => typeof tenant !== "string" || !TENANT_ID.test(tenant))
  ) {
    return { ok: false, reason: "invalid-policy" };
  }
  if (assertedTenant !== undefined) {
    return authority.tenants.includes(assertedTenant)
      ? { ok: true, tenantId: assertedTenant }
      : { ok: false, reason: "forbidden" };
  }
  return authority.tenants.length === 1
    ? { ok: true, tenantId: authority.tenants[0] }
    : { ok: false, reason: "missing" };
}

/**
 * Claims tenant authority (decision 0015 §1): the tenant comes from a verified
 * end-user token, never from the request. A tenant header may only repeat it.
 * The claimed tenant must still be one the minting credential may serve, read
 * live, so narrowing a bound credential's tenants also narrows its tokens.
 */
export function resolveClaimsTenant(
  claimedTenant: string,
  mintingAuthority: TenantAuthority,
  assertedTenant: string | undefined,
): TenantResolution {
  if (assertedTenant !== undefined && assertedTenant !== claimedTenant) {
    return { ok: false, reason: "forbidden" };
  }
  if (!TENANT_ID.test(claimedTenant)) return { ok: false, reason: "forbidden" };
  return resolveCredentialTenant(mintingAuthority, claimedTenant);
}
