import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway-credentials/store", () => ({
  authenticateGatewayCredential: vi.fn(),
  readLiveServerCredential: vi.fn(),
}));
vi.mock("@/lib/embed-access/store", () => ({ readEmbedGrant: vi.fn() }));
import { authenticateEmbedToken } from "./authenticate";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import { signEmbedToken } from "./token";

const NOW = new Date("2026-10-17T12:00:00Z");
const TARGET = { project: "acme-analytics", environment: "production" };
const CREDENTIAL_ID = "4c1f8a52-8f1e-4c4f-9a83-0d7c5f0b9e11";
const KEYS: EmbedSigningKeys = {
  currentKeyId: "k1",
  keys: new Map([["k1", new Uint8Array(32).fill(1)]]),
};

const PERMISSION_SET = {
  id: "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b",
  name: "shipper",
  datasets: { shipments: { dimensions: "*", measures: "*" } },
} as never as { id: string };
const grant = async () => ({ tenantKey: "northwind", permissionSet: PERMISSION_SET }) as never;

const credential = (tenants: string[]) => ({
  credentialId: CREDENTIAL_ID,
  projectId: "proj-1",
  kind: "server" as const,
  roles: ["analyst"],
  scopes: ["datasets:read"],
  tenantAuthority: { kind: "bound" as const, tenants },
});

async function token(tenantId = "northwind") {
  return (
    await signEmbedToken(
      {
        credentialId: CREDENTIAL_ID,
        target: TARGET,
        subject: "user-17",
        tenantId,
        permissionSetId: PERMISSION_SET.id,
        constraints: [{ filter: "account_id", operator: "eq", value: 42 }],
      },
      KEYS,
      { now: NOW, ttlSeconds: 600 },
    )
  ).token;
}

describe("embed token authentication", () => {
  it("runs as the end user, with the minting credential's live roles and scopes", async () => {
    const readCredential = vi.fn(async () => credential(["northwind"]));
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      readCredential,
      readGrant: grant,
      registerTenant: async () => undefined,
      now: NOW,
    });

    expect(readCredential).toHaveBeenCalledWith(CREDENTIAL_ID, TARGET, NOW);
    expect(outcome).toMatchObject({
      ok: true,
      principal: {
        subject: `embed:${CREDENTIAL_ID}:user-17`,
        roles: ["analyst"],
        scopes: ["datasets:read"],
      },
      tenantId: "northwind",
      permissionSet: PERMISSION_SET,
      constraints: [{ filter: "account_id", operator: "eq", value: 42 }],
    });
  });

  it("refuses once the tenant is disabled or the permission set deleted", async () => {
    const readGrant = vi.fn(async () => null);
    const registerTenant = vi.fn(async () => undefined);
    const diagnoseGrantMiss = vi.fn(async () => "HQ_CLOUD_ACCESS_TENANT_DISABLED" as const);
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      readCredential: async () => credential(["northwind"]),
      readGrant,
      registerTenant,
      diagnoseGrantMiss,
      now: NOW,
    });
    // A miss tries first-use registration, then reads again; a disabled tenant stays disabled.
    expect(registerTenant).toHaveBeenCalledWith("proj-1", "northwind", PERMISSION_SET.id);
    expect(readGrant).toHaveBeenCalledTimes(2);
    expect(readGrant).toHaveBeenCalledWith("proj-1", "northwind", PERMISSION_SET.id);
    // The caller is told only "tenant-forbidden"; the project's Logs get the cause.
    expect(diagnoseGrantMiss).toHaveBeenCalledWith("proj-1", "northwind", PERMISSION_SET.id);
    expect(outcome).toEqual({
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TENANT_DISABLED",
        projectId: "proj-1",
        credentialId: CREDENTIAL_ID,
        tenantId: "northwind",
        subject: "user-17",
        tenantMcpGrantId: null,
      },
    });
  });

  it("expands a set covering every published dataset against the live release", async () => {
    const readContract = vi.fn(async () => ({
      deployment: { datasets: [{ name: "shipments", endpoint: {} }, { name: "lookups" }] },
    }));
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      readCredential: async () => credential(["northwind"]),
      readGrant: async () =>
        ({ tenantKey: "northwind", permissionSet: { ...PERMISSION_SET, datasets: "*" } }) as never,
      registerTenant: async () => undefined,
      readContract: readContract as never,
      now: NOW,
    });
    expect(readContract).toHaveBeenCalledWith(TARGET);
    // Every published dataset, including relationship targets with no endpoint of their own.
    expect(outcome.ok && outcome.permissionSet.datasets).toEqual({
      shipments: { dimensions: "*", measures: "*" },
      lookups: { dimensions: "*", measures: "*" },
    });
  });

  it("registers nothing for a tenant it already knows", async () => {
    const registerTenant = vi.fn(async () => undefined);
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      readCredential: async () => credential(["northwind"]),
      readGrant: grant,
      registerTenant,
      now: NOW,
    });
    expect(outcome.ok).toBe(true);
    expect(registerTenant).not.toHaveBeenCalled();
  });

  it("refuses every token of a revoked or expired credential", async () => {
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      readCredential: async () => null,
      findCredentialProject: async () => "proj-1",
      now: NOW,
    });
    expect(outcome).toMatchObject({
      ok: false,
      reason: "unauthenticated",
      refusal: { code: "HQ_CLOUD_ACCESS_CREDENTIAL_REVOKED", projectId: "proj-1" },
    });
  });

  it("refuses a tenant the credential was narrowed away from after minting", async () => {
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      readCredential: async () => credential(["globex"]),
      now: NOW,
    });
    expect(outcome).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED", tenantId: "northwind" },
    });
  });

  it("refuses a tenant header that tries to switch tenants", async () => {
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, "globex", {
      readCredential: async () => credential(["northwind", "globex"]),
      readGrant: grant,
      registerTenant: async () => undefined,
      now: NOW,
    });
    expect(outcome).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH", tenantId: "northwind" },
    });
  });

  it("names an expired token minted for this project, attributed to its key's project", async () => {
    const findCredentialProject = vi.fn(async () => "proj-1");
    const later = new Date(NOW.getTime() + 60 * 60 * 1_000);
    const outcome = await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
      findCredentialProject,
      now: later,
    });
    expect(findCredentialProject).toHaveBeenCalledWith(CREDENTIAL_ID, TARGET);
    expect(outcome).toEqual({
      ok: false,
      reason: "unauthenticated",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
        projectId: "proj-1",
        credentialId: CREDENTIAL_ID,
        tenantId: "northwind",
        subject: "user-17",
      },
    });
  });

  it("attributes nothing for a token minted for another project, or a key outside this one", async () => {
    const later = new Date(NOW.getTime() + 60 * 60 * 1_000);
    const other = { project: "globex-analytics", environment: "production" };
    const findCredentialProject = vi.fn(async () => "proj-1");
    expect(
      await authenticateEmbedToken(await token(), other, KEYS, undefined, {
        findCredentialProject,
        now: later,
      }),
    ).toEqual({ ok: false, reason: "unauthenticated" });
    expect(findCredentialProject).not.toHaveBeenCalled();
    expect(
      await authenticateEmbedToken(await token(), TARGET, KEYS, undefined, {
        findCredentialProject: async () => null,
        now: later,
      }),
    ).toEqual({ ok: false, reason: "unauthenticated" });
  });

  it("refuses everything when no signing keys are configured", async () => {
    const readCredential = vi.fn();
    const outcome = await authenticateEmbedToken(await token(), TARGET, null, undefined, {
      readCredential,
      now: NOW,
    });
    expect(outcome).toEqual({ ok: false, reason: "not-configured" });
    expect(readCredential).not.toHaveBeenCalled();
  });
});
