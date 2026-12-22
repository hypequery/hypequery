import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  setCustomerAccessMode: vi.fn(),
  setAllowedOrigins: vi.fn(),
  proveCustomerAccess: vi.fn(),
  readEmbedOidcClient: vi.fn(),
  saveOidcClient: vi.fn(),
  createSigningKey: vi.fn(),
  revokeSigningKey: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/customer-access/set-access-mode", () => ({
  setCustomerAccessMode: mocks.setCustomerAccessMode,
}));
vi.mock("@/lib/customer-access/allowed-origins", () => ({
  setAllowedOrigins: mocks.setAllowedOrigins,
}));
vi.mock("@/lib/tenant-mcp/oidc-client-store", () => ({
  EmbedOidcPrerequisiteError: class extends Error {},
  readEmbedOidcClient: mocks.readEmbedOidcClient,
}));
vi.mock("@/lib/customer-access/oidc-client", () => ({
  saveOidcClient: mocks.saveOidcClient,
  oidcAddresses: async () => null,
}));
vi.mock("@/lib/signing-keys/store", () => ({
  MAX_ACTIVE_SIGNING_KEYS: 10,
  createSigningKey: mocks.createSigningKey,
  revokeSigningKey: mocks.revokeSigningKey,
}));
vi.mock("@/lib/customer-access/prove", () => ({ proveCustomerAccess: mocks.proveCustomerAccess }));
vi.mock("@/lib/customer-gateway/prove-dependencies", () => ({ proveDependencies: () => ({}) }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: {
      project: { id: "project-id", endpointSlug: "acme-logistics", protocolName: "acme-logistics" },
      target: { project: "acme:logistics", environment: "production" },
    },
  }),
}));

import { connectorTools } from "@/lib/connector/tools";
import {
  customerAccessCreateKey,
  customerAccessProve,
  customerAccessSetMode,
  customerSettingsSet,
  jwtIssuerSave,
  oidcClientSave,
  signingKeysCreate,
  signingKeysList,
  signingKeysRevoke,
} from "./customer-auth";
import type { OperationActor, OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { runOperation } from "./run";

const run = (
  operation: unknown,
  raw: Record<string, unknown>,
  role = "admin",
  via: OperationActor["via"] = "bearer",
) =>
  runOperation(
    operation as OperationDefinition,
    { userId: "user-id", organizationId: "org", organizationSlug: "acme", role, via },
    raw,
    { requestId: "req_test", origin: "https://cloud.hypequery.com" },
  );
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
}

describe("customer auth operations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("never offers an operation that returns a key's token to the connector, but offers the proof", () => {
    const names = connectorTools([
      customerAccessSetMode,
      customerAccessCreateKey,
      customerAccessProve,
    ] as never).map((tool) => tool.tool.name);
    expect(names).toContain("customer_access_set_mode");
    expect(names).not.toContain("customer_access_create_key");
    expect(names).toContain("customer_access_prove");
  });

  it("sets the mode without creating a key, and creates one only when asked", async () => {
    mocks.setCustomerAccessMode.mockResolvedValue({ access: { mode: "jwt" } });
    await run(customerAccessSetMode, { project: "logistics", mode: "jwt" });
    expect(mocks.setCustomerAccessMode).toHaveBeenLastCalledWith({
      projectId: "project-id",
      userId: "user-id",
      mode: "jwt",
    });

    mocks.setCustomerAccessMode.mockResolvedValue({
      access: { mode: "minted" },
      token: "hqgw_v1_x",
    });
    await expect(
      run(customerAccessCreateKey, { project: "logistics", mode: "minted" }),
    ).resolves.toEqual({
      access: { mode: "minted" },
      token: "hqgw_v1_x",
    });
  });

  it("keeps access changes to Admins", async () => {
    expect(
      await code(run(customerAccessSetMode, { project: "logistics", mode: "jwt" }, "member")),
    ).toBe("FORBIDDEN");
  });

  it("names stale origins and invalid issuer settings", async () => {
    mocks.setAllowedOrigins.mockResolvedValue({ status: "stale" });
    expect(
      await code(
        run(customerSettingsSet, {
          project: "logistics",
          allowedOrigins: ["https://app.example.com"],
          expectedRevision: 1,
        }),
      ),
    ).toBe("STALE_REVISION");

    expect(await code(run(jwtIssuerSave, { project: "logistics", issuer: "not a url" }))).toBe(
      "INVALID_INPUT",
    );
  });

  it("asks for confirmation before a new issuer ends customers' sign-ins", async () => {
    mocks.readEmbedOidcClient.mockResolvedValue({ issuer: "https://old.example.com" });
    mocks.saveOidcClient.mockResolvedValue({ status: "saved", client: {} });
    const input = {
      project: "logistics",
      issuer: "https://new.example.com",
      clientId: "client",
      expectedRevision: 2,
    };

    expect(await code(run(oidcClientSave, input))).toBe("CONFIRMATION_REQUIRED");
    expect(mocks.saveOidcClient).not.toHaveBeenCalled();
    await run(oidcClientSave, { ...input, confirm: true });
    expect(mocks.saveOidcClient).toHaveBeenCalledWith(
      "project-id",
      expect.not.objectContaining({ confirm: true }),
      "user-id",
    );

    mocks.saveOidcClient.mockClear();
    await run(oidcClientSave, { ...input, issuer: "https://old.example.com" });
    expect(mocks.saveOidcClient).toHaveBeenCalled();
  });

  it("publishes the identity provider fields, and keeps the OIDC secret off the connector", () => {
    const properties = Object.keys(
      (z.toJSONSchema(jwtIssuerSave.input, { io: "input" }) as { properties: object }).properties,
    );
    expect(properties).toEqual(
      expect.arrayContaining(["issuer", "audience", "jwksUri", "tenantClaim", "project"]),
    );
    expect(oidcClientSave.surfaces?.connector).toBe(false);
  });

  it.each(["bearer", "oauth", "management-token"] as const)(
    "proves scoping as the calling member's principal, with no request to replay (%s)",
    async (via) => {
      mocks.proveCustomerAccess.mockResolvedValue({ ok: true, rowCount: 3 });

      await expect(
        run(customerAccessProve, { project: "logistics", tenantId: "northwind" }, "admin", via),
      ).resolves.toEqual({ result: { ok: true, rowCount: 3 } });
      const [, context] = mocks.proveCustomerAccess.mock.calls[0]!;
      expect(context).toEqual(
        expect.objectContaining({
          member: { userId: "user-id" },
          cloudOrigin: "https://cloud.hypequery.com",
          projectId: "project-id",
        }),
      );
      expect(context).not.toHaveProperty("request");
    },
  );

  it("keeps the proof to members who can manage keys", async () => {
    expect(
      await code(
        run(customerAccessProve, { project: "logistics", tenantId: "northwind" }, "member"),
      ),
    ).toBe("FORBIDDEN");
    expect(mocks.proveCustomerAccess).not.toHaveBeenCalled();
  });

  it("keeps creating a signing key off the connector; listing and revoking stay on it", () => {
    const names = connectorTools([
      signingKeysList,
      signingKeysCreate,
      signingKeysRevoke,
    ] as never).map((tool) => tool.tool.name);
    expect(names).toEqual(expect.arrayContaining(["signing_keys_list", "signing_keys_revoke"]));
    expect(names).not.toContain("signing_keys_create");
  });

  it("returns a new signing key's private key once, with what a minter needs", async () => {
    mocks.createSigningKey.mockResolvedValue({
      key: {
        id: "key-id",
        kid: "hqsk_abcdefghijklmnopqrstuv",
        label: "Production",
        publicKey: "x".repeat(43),
        createdAt: new Date("2026-11-13T12:00:00Z"),
        revokedAt: null,
      },
      privateJwk: { kty: "OKP", crv: "Ed25519", x: "x".repeat(43), d: "d".repeat(43) },
    });
    const result = (await run(signingKeysCreate, {
      project: "logistics",
      label: "Production",
      roles: ["analyst"],
    })) as { key: { publicJwk: object; active: boolean }; privateKey: string; audience: string };
    expect(mocks.createSigningKey).toHaveBeenCalledWith({
      projectId: "project-id",
      label: "Production",
      roles: ["analyst"],
      scopes: [],
      actorUserId: "user-id",
    });
    expect(JSON.parse(result.privateKey)).toMatchObject({ d: "d".repeat(43) });
    expect(result.key.publicJwk).not.toHaveProperty("d");
    expect(result.key.active).toBe(true);
    expect(result.audience).toBe("hypequery-agent:acme-logistics");

    mocks.createSigningKey.mockResolvedValue("limit");
    expect(await code(run(signingKeysCreate, { project: "logistics", label: "Another" }))).toBe(
      "SIGNING_KEY_LIMIT",
    );
  });

  it("keeps signing keys to Admins, and reports a key that isn't active here", async () => {
    expect(await code(run(signingKeysCreate, { project: "logistics", label: "x" }, "member"))).toBe(
      "FORBIDDEN",
    );
    expect(mocks.createSigningKey).not.toHaveBeenCalled();

    const key = "7d3c2c0e-8f5b-4a39-9a51-1b2c3d4e5f60";
    mocks.revokeSigningKey.mockResolvedValue(false);
    expect(await code(run(signingKeysRevoke, { project: "logistics", key, confirm: true }))).toBe(
      "SIGNING_KEY_NOT_FOUND",
    );
    mocks.revokeSigningKey.mockResolvedValue(true);
    await expect(
      run(signingKeysRevoke, { project: "logistics", key, confirm: true }),
    ).resolves.toEqual({ revoked: true });
    expect(mocks.revokeSigningKey).toHaveBeenLastCalledWith("project-id", key, "user-id");
  });
});
