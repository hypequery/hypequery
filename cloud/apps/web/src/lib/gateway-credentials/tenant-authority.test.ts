import { describe, expect, it } from "vitest";
import { resolveClaimsTenant, resolveCredentialTenant } from "./tenant-authority";

describe("credential tenant authority", () => {
  it("lets an explicitly trusted backend assert a tenant", () => {
    expect(resolveCredentialTenant({ kind: "trusted-server" }, "customer-42")).toEqual({
      ok: true,
      tenantId: "customer-42",
    });
  });

  it("derives a single bound tenant and rejects forged selection", () => {
    const authority = { kind: "bound" as const, tenants: ["customer-42"] };
    expect(resolveCredentialTenant(authority, undefined)).toEqual({
      ok: true,
      tenantId: "customer-42",
    });
    expect(resolveCredentialTenant(authority, "customer-43")).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });

  it("requires explicit selection from a multi-tenant allowlist", () => {
    const authority = { kind: "bound" as const, tenants: ["customer-42", "customer-43"] };
    expect(resolveCredentialTenant(authority, undefined)).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(resolveCredentialTenant(authority, "customer-43")).toEqual({
      ok: true,
      tenantId: "customer-43",
    });
  });

  it("fails closed for an invalid stored policy", () => {
    expect(resolveCredentialTenant({ kind: "bound", tenants: [] }, undefined)).toEqual({
      ok: false,
      reason: "invalid-policy",
    });
  });

  it("gives an internal-only grant no tenant, and refuses one it names", () => {
    expect(resolveCredentialTenant({ kind: "internal" }, undefined)).toEqual({
      ok: true,
      tenantId: undefined,
    });
    expect(resolveCredentialTenant({ kind: "internal" }, "customer-42")).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(resolveClaimsTenant("customer-42", { kind: "internal" }, undefined)).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });
});

describe("claims tenant authority", () => {
  const bound = { kind: "bound" as const, tenants: ["customer-42", "customer-43"] };

  it("takes the tenant from the claim when the minting credential still permits it", () => {
    expect(resolveClaimsTenant("customer-42", bound, undefined)).toEqual({
      ok: true,
      tenantId: "customer-42",
    });
    expect(resolveClaimsTenant("anyone", { kind: "trusted-server" }, undefined)).toEqual({
      ok: true,
      tenantId: "anyone",
    });
  });

  it("refuses a header that disagrees with the claim, even one the credential permits", () => {
    expect(resolveClaimsTenant("customer-42", bound, "customer-43")).toEqual({
      ok: false,
      reason: "forbidden",
    });
    expect(resolveClaimsTenant("customer-42", bound, "customer-42")).toEqual({
      ok: true,
      tenantId: "customer-42",
    });
  });

  it("refuses a claimed tenant the minting credential no longer permits", () => {
    expect(resolveClaimsTenant("customer-44", bound, undefined)).toEqual({
      ok: false,
      reason: "forbidden",
    });
  });
});
