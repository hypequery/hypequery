import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  readTenantMcpRefreshToken: vi.fn(),
  rotateTenantMcpRefreshToken: vi.fn(),
  releaseTenantMcpRefreshToken: vi.fn(async () => undefined),
  revokeTenantMcpTokenFamily: vi.fn(async () => undefined),
  revokeTenantMcpGrant: vi.fn(async () => true),
  issueTenantMcpTokens: vi.fn(),
  upsertTenantMcpGrant: vi.fn(async () => "grant-1"),
  setTenantMcpUpstreamRefreshToken: vi.fn(async () => undefined),
  refreshUpstream: vi.fn(),
  redeemTenantMcpCode: vi.fn(),
  findTenantMcpTokenFamily: vi.fn(),
  verifyTenantIdToken: vi.fn(),
}));

vi.mock("@/lib/embed-access/store", () => ({
  findEmbedPermissionSetByName: vi.fn(),
  isEmbedTenantEnabled: vi.fn(async () => true),
}));
vi.mock("@/lib/embed-jwt/jwks", () => ({ embedJwksCache: vi.fn() }));
vi.mock("@/lib/embed-tokens/authenticate", () => ({
  resolveEmbedPrincipal: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/endpoints/mcp-scope", () => ({ MCP_REQUIRED_SCOPE: "mcp" }));
vi.mock("@/lib/secrets/runtime-cipher", () => ({ secretCipherForRuntime: () => ({}) }));
vi.mock("./authorization-store", () => ({
  forgetTenantMcpAuthorization: vi.fn(async () => undefined),
  redeemTenantMcpCode: mocks.redeemTenantMcpCode,
}));
vi.mock("./client-store", () => ({ authenticateTenantMcpClient: vi.fn(async () => true) }));
vi.mock("./client-registration", () => ({ presentedClient: vi.fn() }));
vi.mock("./id-token", () => ({ verifyTenantIdToken: mocks.verifyTenantIdToken }));
vi.mock("./oidc-client-store", () => ({
  decryptOidcClientSecret: vi.fn(async () => "client-secret"),
  decryptUpstreamRefreshToken: vi.fn(async () => "upstream-refresh"),
  encryptUpstreamRefreshToken: vi.fn(async () => ({ sealed: "rotated" })),
}));
vi.mock("./upstream", () => ({
  refreshUpstream: async (...args: unknown[]) => {
    mocks.calls.push("upstream");
    return mocks.refreshUpstream(...args);
  },
}));
vi.mock("./grant-store", () => ({
  TENANT_MCP_REAUTHENTICATE_AFTER_MS: 12 * 60 * 60 * 1_000,
  findTenantMcpTokenFamily: mocks.findTenantMcpTokenFamily,
  issueTenantMcpTokens: mocks.issueTenantMcpTokens,
  readTenantMcpRefreshToken: mocks.readTenantMcpRefreshToken,
  releaseTenantMcpRefreshToken: mocks.releaseTenantMcpRefreshToken,
  revokeTenantMcpGrant: mocks.revokeTenantMcpGrant,
  revokeTenantMcpGrantsForTenant: vi.fn(),
  revokeTenantMcpTokenFamily: mocks.revokeTenantMcpTokenFamily,
  rotateTenantMcpRefreshToken: async (...args: unknown[]) => {
    mocks.calls.push("rotate");
    return mocks.rotateTenantMcpRefreshToken(...args);
  },
  setTenantMcpUpstreamRefreshToken: mocks.setTenantMcpUpstreamRefreshToken,
  upsertTenantMcpGrant: mocks.upsertTenantMcpGrant,
}));

import type { TenantOAuthContext } from "./authorize-handlers";
import {
  exchangeTenantMcpGrant,
  revokeTenantMcpToken,
  type TenantTokenEndpoint,
} from "./token-handlers";

const signIn = {
  projectId: "proj-1",
  oidcClientId: "oidc-1",
  issuer: "https://login.acme.example",
  credentialId: "cred-1",
  tokenEndpoint: "https://login.acme.example/token",
  clientId: "cloud-client",
  tokenEndpointAuthMethod: "client_secret_basic",
  mapping: { defaultPermissionSetId: "set-1" },
} as unknown as TenantOAuthContext["signIn"];
const context = { origin: "https://acme.example", target: {}, signIn } as TenantOAuthContext;
const endpoint: TenantTokenEndpoint = {
  scope: { audience: "customer_origin", projectId: "proj-1" },
  contextFor: async () => context,
  tokenScope: "mcp",
};
const refreshToken = `hqmcr_${"r".repeat(43)}`;
const stored = {
  grantId: "grant-1",
  projectId: "proj-1",
  oidcClientId: "oidc-1",
  issuer: "https://login.acme.example",
  subject: "user-1",
  tenantKey: "northwind",
  permissionSetId: "set-1",
  constraints: [],
  clientId: "client-1",
  tokenId: "token-1",
  familyId: "family-1",
  expiresAt: new Date(Date.now() + 60_000),
  rotatedAt: null,
  tokenRevokedAt: null,
  grantRevokedAt: null,
  upstreamRefreshToken: { sealed: "upstream" },
  authenticatedAt: new Date(),
};
const issued = { accessToken: "access", refreshToken: "refresh", expiresIn: 600 };

function refresh() {
  return exchangeTenantMcpGrant(
    endpoint,
    new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
    "client-1",
    async () => true,
  );
}

describe("tenant MCP refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls = [];
    mocks.readTenantMcpRefreshToken.mockResolvedValue(stored);
    mocks.rotateTenantMcpRefreshToken.mockResolvedValue(true);
    mocks.refreshUpstream.mockResolvedValue({ ok: true, idToken: null, refreshToken: null });
    mocks.issueTenantMcpTokens.mockResolvedValue(issued);
  });

  it("spends the refresh token before asking the provider, then issues into its family", async () => {
    const response = await refresh();

    expect(response.status).toBe(200);
    expect(mocks.calls).toEqual(["rotate", "upstream"]);
    expect(mocks.issueTenantMcpTokens).toHaveBeenCalledWith(
      "grant-1",
      { familyId: "family-1", tokenId: "token-1" },
      expect.any(Date),
    );
  });

  it("never asks the provider for the loser of a double-fired refresh", async () => {
    mocks.rotateTenantMcpRefreshToken.mockResolvedValue(false);

    const response = await refresh();

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    expect(mocks.calls).toEqual(["rotate"]);
    expect(mocks.revokeTenantMcpTokenFamily).toHaveBeenCalledWith("family-1");
    // A stale provider token is never presented, so the grant isn't ended as refused.
    expect(mocks.revokeTenantMcpGrant).not.toHaveBeenCalled();
  });

  it("hands the refresh token back when the provider can't be reached", async () => {
    mocks.refreshUpstream.mockResolvedValue({ ok: false, reason: "unavailable" });

    const response = await refresh();

    expect(await response.json()).toMatchObject({ error: "temporarily_unavailable" });
    const [tokenId, rotatedAt] = mocks.rotateTenantMcpRefreshToken.mock.calls[0]!;
    expect(mocks.releaseTenantMcpRefreshToken).toHaveBeenCalledWith(tokenId, rotatedAt);
    expect(mocks.issueTenantMcpTokens).not.toHaveBeenCalled();
  });

  it("hands the refresh token back when renewing throws", async () => {
    mocks.refreshUpstream.mockRejectedValue(new Error("boom"));

    await expect(refresh()).rejects.toThrow("boom");
    expect(mocks.releaseTenantMcpRefreshToken).toHaveBeenCalledOnce();
  });

  it("ends the grant when the provider refuses the renewal it was asked for", async () => {
    mocks.refreshUpstream.mockResolvedValue({ ok: false, reason: "rejected" });

    const response = await refresh();

    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    expect(mocks.revokeTenantMcpGrant).toHaveBeenCalledWith(
      "proj-1",
      "grant-1",
      expect.anything(),
      "provider-refused",
    );
    expect(mocks.releaseTenantMcpRefreshToken).not.toHaveBeenCalled();
  });

  describe("when the provider returns a new ID token", () => {
    const claims = {
      subject: "user-1",
      tenantId: "northwind",
      permissionSetName: null,
      constraints: [{ filter: "region", operator: "eq", value: "eu" }],
      label: null,
    };
    beforeEach(() => {
      // The key order Postgres jsonb gives back.
      const constraints = [{ value: "eu", filter: "region", operator: "eq" }];
      mocks.readTenantMcpRefreshToken.mockResolvedValue({ ...stored, constraints });
      mocks.refreshUpstream.mockResolvedValue({
        ok: true,
        idToken: "eyJ.a.b",
        refreshToken: "rotated",
      });
    });

    it("renews a user whose constraints are the same, however they were stored", async () => {
      mocks.verifyTenantIdToken.mockResolvedValue(claims);
      expect((await refresh()).status).toBe(200);
      expect(mocks.revokeTenantMcpGrant).not.toHaveBeenCalled();
    });

    it("ends the grant when the constraints changed", async () => {
      mocks.verifyTenantIdToken.mockResolvedValue({ ...claims, constraints: [] });
      expect(await (await refresh()).json()).toMatchObject({ error: "invalid_grant" });
      expect(mocks.revokeTenantMcpGrant).toHaveBeenCalledWith(
        "proj-1",
        "grant-1",
        expect.anything(),
        "claims-changed",
      );
    });

    it("keeps the grant and the rotated provider token when its keys can't be read", async () => {
      mocks.verifyTenantIdToken.mockResolvedValue("keys-unavailable");
      expect(await (await refresh()).json()).toMatchObject({ error: "temporarily_unavailable" });
      expect(mocks.revokeTenantMcpGrant).not.toHaveBeenCalled();
      expect(mocks.issueTenantMcpTokens).not.toHaveBeenCalled();
      expect(mocks.setTenantMcpUpstreamRefreshToken).toHaveBeenCalledWith("grant-1", {
        sealed: "rotated",
      });
      expect(mocks.releaseTenantMcpRefreshToken).toHaveBeenCalledOnce();
    });
  });

  it("refuses when the family or grant was revoked while it refreshed", async () => {
    mocks.issueTenantMcpTokens.mockResolvedValue(null);

    const response = await refresh();

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("ends the family when a rotated token is presented again", async () => {
    mocks.readTenantMcpRefreshToken.mockResolvedValue({ ...stored, rotatedAt: new Date() });

    const response = await refresh();

    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    expect(mocks.revokeTenantMcpTokenFamily).toHaveBeenCalledWith("family-1");
    expect(mocks.calls).toEqual([]);
  });
});

// Review round two: the client secret is checked in-process now, so a spent,
// revoked or expired token must be refused before it is checked; otherwise
// one old token gives unlimited guesses at the secret.
describe("tenant MCP token checks before the client secret", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["rotated", { rotatedAt: new Date() }],
    ["revoked", { tokenRevokedAt: new Date() }],
    ["from a revoked grant", { grantRevokedAt: new Date() }],
    ["expired", { expiresAt: new Date(Date.now() - 1_000) }],
  ])("refuses a %s refresh token without checking the secret", async (_label, change) => {
    mocks.readTenantMcpRefreshToken.mockResolvedValue({ ...stored, ...change });
    const authenticated = vi.fn(async () => false);
    const response = await exchangeTenantMcpGrant(
      endpoint,
      new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      "client-1",
      authenticated,
    );
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    expect(authenticated).not.toHaveBeenCalled();
  });

  it("still checks the secret for a live refresh token", async () => {
    mocks.readTenantMcpRefreshToken.mockResolvedValue(stored);
    const authenticated = vi.fn(async () => false);
    const response = await exchangeTenantMcpGrant(
      endpoint,
      new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      "client-1",
      authenticated,
    );
    expect(await response.json()).toMatchObject({ error: "invalid_client" });
    expect(authenticated).toHaveBeenCalledOnce();
  });

  it("revokes nothing and checks no secret for a family already ended", async () => {
    mocks.findTenantMcpTokenFamily.mockResolvedValue({
      familyId: "family-1",
      clientId: "client-1",
      ended: true,
    });
    const authenticated = vi.fn(async () => true);
    await revokeTenantMcpToken(
      { audience: "customer_origin", projectId: "proj-1" },
      new URLSearchParams({ token: refreshToken }),
      { clientId: "client-1" } as never,
      authenticated,
    );
    expect(authenticated).not.toHaveBeenCalled();
    expect(mocks.revokeTenantMcpTokenFamily).not.toHaveBeenCalled();
  });
});

describe("tenant MCP code redemption", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses the code when the grant was revoked before its tokens were issued", async () => {
    const verifier = "v".repeat(43);
    const { createHash } = await import("node:crypto");
    mocks.redeemTenantMcpCode.mockResolvedValue({
      id: "auth-1",
      projectId: "proj-1",
      clientId: "client-1",
      clientName: "Claude",
      redirectUri: "https://client.example/cb",
      codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
      subject: "user-1",
      subjectLabel: null,
      tenantKey: "northwind",
      permissionSetId: "set-1",
      constraints: [],
      upstreamRefreshToken: null,
    });
    mocks.issueTenantMcpTokens.mockResolvedValue(null);

    const response = await exchangeTenantMcpGrant(
      endpoint,
      new URLSearchParams({
        grant_type: "authorization_code",
        code: `hqmcc_${"c".repeat(43)}`,
        redirect_uri: "https://client.example/cb",
        code_verifier: verifier,
      }),
      "client-1",
      async () => true,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    expect(mocks.upsertTenantMcpGrant).toHaveBeenCalled();
  });
});
