import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway-credentials/store", () => ({ readLiveServerCredential: vi.fn() }));

import { authenticateCustomerJwt } from "./authenticate";
import type { EmbedJwtIssuer } from "./store";

const TARGET = { project: "acme-analytics", environment: "production" };
const ISSUER = {
  projectId: "proj-1",
  credentialId: "cred-1",
  defaultPermissionSetId: "default-set",
} as EmbedJwtIssuer;

vi.mock("./verify", () => ({
  verifyCustomerJwtWithReason: vi.fn(async (token: string) =>
    token === "valid"
      ? {
          ok: true,
          claims: {
            subject: "user-17",
            tenantId: "northwind",
            permissionSetName: null,
            constraints: [],
          },
        }
      : token === "named"
        ? {
            ok: true,
            claims: {
              subject: "user-17",
              tenantId: "northwind",
              permissionSetName: "shipper",
              constraints: [],
            },
          }
        : token === "expired"
          ? {
              ok: false,
              refusal: {
                code: "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
                subject: "user-17",
                tenantId: "northwind",
              },
            }
          : { ok: false, refusal: null },
  ),
}));

const credential = {
  credentialId: "cred-1",
  projectId: "proj-1",
  kind: "server" as const,
  roles: ["analyst"],
  scopes: [],
  tenantAuthority: { kind: "trusted-server" as const },
};

function deps(overrides: Record<string, unknown> = {}) {
  return {
    readIssuer: vi.fn(async () => ISSUER),
    keysFor: vi.fn(() => (async () => ({})) as never),
    findPermissionSetId: vi.fn(async () => "named-set"),
    readCredential: vi.fn(async () => credential),
    registerTenant: vi.fn(async () => undefined),
    readGrant: vi.fn(async (_env: string, _tenant: string, setId: string) => ({
      tenantKey: "northwind",
      permissionSet: { id: setId, name: "x", datasets: {} },
    })) as never,
    ...overrides,
  };
}

describe("customer JWT authentication", () => {
  it("resolves to the same principal a minted token would, under the issuer's credential", async () => {
    const d = deps();
    const outcome = await authenticateCustomerJwt("valid", TARGET, undefined, d);
    expect(outcome).toMatchObject({
      ok: true,
      principal: { subject: "embed:cred-1:user-17", roles: ["analyst"] },
      tenantId: "northwind",
      permissionSet: { id: "default-set" },
    });
    expect(d.readCredential).toHaveBeenCalledWith("cred-1", TARGET, expect.any(Date));
  });

  it("looks a named permission set up in the issuer's project", async () => {
    const d = deps();
    const outcome = await authenticateCustomerJwt("named", TARGET, undefined, d);
    expect(d.findPermissionSetId).toHaveBeenCalledWith("proj-1", "shipper");
    expect(outcome).toMatchObject({ ok: true, permissionSet: { id: "named-set" } });
  });

  it("refuses when no issuer is configured, the token doesn't verify, or the set is unknown", async () => {
    expect(
      await authenticateCustomerJwt(
        "valid",
        TARGET,
        undefined,
        deps({ readIssuer: async () => null }),
      ),
    ).toEqual({ ok: false, reason: "unauthenticated" });
    expect(await authenticateCustomerJwt("forged", TARGET, undefined, deps())).toEqual({
      ok: false,
      reason: "unauthenticated",
    });
    expect(
      await authenticateCustomerJwt(
        "named",
        TARGET,
        undefined,
        deps({ findPermissionSetId: async () => null }),
      ),
    ).toEqual({
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
        projectId: "proj-1",
        credentialId: "cred-1",
        tenantId: "northwind",
        subject: "user-17",
      },
    });
  });

  it("names why a token signed by the project's keys was refused, for its Logs only", async () => {
    expect(await authenticateCustomerJwt("expired", TARGET, undefined, deps())).toEqual({
      ok: false,
      reason: "unauthenticated",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
        projectId: "proj-1",
        credentialId: "cred-1",
        tenantId: "northwind",
        subject: "user-17",
      },
    });
  });

  it("attributes nothing when the signature didn't verify", async () => {
    const outcome = await authenticateCustomerJwt("forged", TARGET, undefined, deps());
    expect(outcome).toEqual({ ok: false, reason: "unauthenticated" });
  });

  it("refuses everything once the issuer's credential is revoked", async () => {
    expect(
      await authenticateCustomerJwt(
        "valid",
        TARGET,
        undefined,
        deps({ readCredential: async () => null }),
      ),
    ).toMatchObject({
      ok: false,
      reason: "unauthenticated",
      refusal: { code: "HQ_CLOUD_ACCESS_CREDENTIAL_REVOKED", projectId: "proj-1" },
    });
  });
});
