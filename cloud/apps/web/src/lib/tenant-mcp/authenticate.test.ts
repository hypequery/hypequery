import { describe, expect, it, vi } from "vitest";

// The credential store reads the server environment on load; every read here is injected.
vi.mock("@/lib/gateway-credentials/store", () => ({ readLiveServerCredential: vi.fn() }));

import { authenticateTenantMcpToken } from "./authenticate";

const TARGET = { project: "acme", environment: "production" };
const TOKEN = `hqmcu_${"a".repeat(43)}`;
const grant = {
  grantId: "grant-1",
  projectId: "proj-1",
  oidcClientId: "oidc-1",
  issuer: "https://acme.eu.auth0.com/",
  subject: "auth0|ann",
  tenantKey: "northwind",
  permissionSetId: "set-1",
  constraints: [],
  clientId: "hqmci_x",
  credentialId: "cred-1",
};
const liveCredential = {
  credentialId: "cred-1",
  projectId: "proj-1",
  kind: "server" as const,
  roles: ["analyst"],
  scopes: [],
  tenantAuthority: { kind: "trusted-server" as const },
};

function dependencies(overrides: Record<string, unknown> = {}) {
  return {
    authenticateToken: vi.fn(async () => grant),
    touchGrant: vi.fn(async () => undefined),
    isTenantEnabled: vi.fn(async () => true),
    revokeTenant: vi.fn(async () => 1),
    readCredential: vi.fn(async () => liveCredential),
    readGrant: vi.fn(async () => ({
      tenantKey: "northwind",
      permissionSet: {
        id: "set-1",
        name: "viewer",
        datasets: { orders: { dimensions: "*", measures: "*" } },
      },
    })),
    registerTenant: vi.fn(async () => undefined),
    ...overrides,
  };
}

const at = (url: string, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers });

describe("tenant sign-in tokens on /mcp", () => {
  it("resolves the grant's end user under the issuer's credential, and marks it used", async () => {
    const deps = dependencies();
    const outcome = await authenticateTenantMcpToken(
      TOKEN,
      at("https://orders-1.hypequery.app/mcp"),
      TARGET,
      deps as never,
    );
    expect(outcome).toMatchObject({
      ok: true,
      subject: "auth0|ann",
      tenantId: "northwind",
      principal: { subject: "embed:cred-1:auth0|ann", roles: ["analyst"] },
      // Named in request history so Admins can recognise the user.
      tenantMcpGrantId: "grant-1",
    });
    expect(deps.readCredential).toHaveBeenCalledWith("cred-1", TARGET, expect.any(Date));
    expect(deps.touchGrant).toHaveBeenCalledWith("grant-1");
    // A missing tenant is never registered from a grant.
    expect(deps.registerTenant).not.toHaveBeenCalled();
  });

  it("is only accepted on the customer origin's /mcp", async () => {
    for (const url of [
      "https://cloud.hypequery.com/api/gateway/acme/production/mcp",
      "https://orders-1.hypequery.app/api/orders",
    ]) {
      const deps = dependencies();
      expect(await authenticateTenantMcpToken(TOKEN, at(url), TARGET, deps as never)).toEqual({
        ok: false,
        reason: "unauthenticated",
      });
      expect(deps.authenticateToken).not.toHaveBeenCalled();
    }
    expect(
      await authenticateTenantMcpToken(
        "hqmcr_" + "a".repeat(43),
        at("https://orders-1.hypequery.app/mcp"),
        TARGET,
        dependencies() as never,
      ),
    ).toEqual({ ok: false, reason: "unauthenticated" });
  });

  it("ends a disabled tenant's grants for good, but not over a mismatched header", async () => {
    const disabled = dependencies({
      readGrant: vi.fn(async () => null),
      isTenantEnabled: vi.fn(async () => false),
      diagnoseGrantMiss: vi.fn(async () => "HQ_CLOUD_ACCESS_TENANT_DISABLED" as const),
    });
    // The caller is told only "tenant-forbidden"; the cause goes to the project's Logs.
    expect(
      await authenticateTenantMcpToken(
        TOKEN,
        at("https://orders-1.hypequery.app/mcp"),
        TARGET,
        disabled as never,
      ),
    ).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TENANT_DISABLED",
        projectId: "proj-1",
        tenantId: "northwind",
      },
    });
    expect(disabled.revokeTenant).toHaveBeenCalledWith(
      "proj-1",
      "northwind",
      { type: "system" },
      "tenant-disabled",
    );

    const header = dependencies();
    expect(
      await authenticateTenantMcpToken(
        TOKEN,
        at("https://orders-1.hypequery.app/mcp", { "x-hypequery-tenant-id": "contoso" }),
        TARGET,
        header as never,
      ),
    ).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH" },
    });
    expect(header.revokeTenant).not.toHaveBeenCalled();
  });
});
