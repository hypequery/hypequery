import { createPrivateKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway-credentials/store", () => ({
  readLiveServerCredential: vi.fn(),
  findServerCredentialProject: vi.fn(async () => null),
}));

import { authenticateSigningKeyJwt } from "./authenticate";
import { generateSigningKey, signingKeyAudience } from "./verify";

const TARGET = { project: "acme-analytics", environment: "production" };
const NOW = new Date("2026-11-13T12:00:00Z");

const generated = generateSigningKey();
const privateKey = createPrivateKey({ key: generated.privateJwk, format: "jwk" });
const stored = {
  kid: generated.kid,
  projectId: "proj-1",
  publicKey: generated.publicKey,
  credentialId: "cred-1",
  revokedAt: null as Date | null,
  protocolName: "acme-analytics",
};

const credential = {
  credentialId: "cred-1",
  projectId: "proj-1",
  kind: "server" as const,
  roles: ["analyst"],
  scopes: [],
  tenantAuthority: { kind: "trusted-server" as const },
};

function sign(
  { kid = generated.kid, audience = signingKeyAudience("acme-analytics") } = {},
  claims: Record<string, unknown> = {},
) {
  return new SignJWT({ tenant: "northwind", permission_set: "shipper", ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setAudience(audience)
    .setSubject("user-17")
    .setIssuedAt(Math.floor(NOW.getTime() / 1_000))
    .setExpirationTime(Math.floor(NOW.getTime() / 1_000) + 600)
    .sign(privateKey);
}

function deps(overrides: Record<string, unknown> = {}) {
  return {
    now: NOW,
    readKey: vi.fn(async (kid: string) => (kid === stored.kid ? stored : null)),
    findPermissionSetId: vi.fn(async () => "set-1"),
    readCredential: vi.fn(async () => credential),
    registerTenant: vi.fn(async () => undefined),
    readGrant: vi.fn(async (_project: string, _tenant: string, setId: string) => ({
      tenantKey: "northwind",
      permissionSet: { id: setId, name: "shipper", datasets: {} },
    })) as never,
    ...overrides,
  };
}

describe("managed-key authentication", () => {
  it("resolves to the end user under the key's credential, tenant and named permission set", async () => {
    const d = deps();
    const outcome = await authenticateSigningKeyJwt(await sign(), TARGET, undefined, d);
    expect(outcome).toMatchObject({
      ok: true,
      principal: { subject: "embed:cred-1:user-17", roles: ["analyst"] },
      subject: "user-17",
      tenantId: "northwind",
      permissionSet: { id: "set-1" },
    });
    expect(d.readKey).toHaveBeenCalledWith(generated.kid, TARGET);
    expect(d.findPermissionSetId).toHaveBeenCalledWith("proj-1", "shipper");
    expect(d.readCredential).toHaveBeenCalledWith("cred-1", TARGET, NOW);
  });

  it("passes on a token naming no key of this project, so the issuer path decides", async () => {
    const d = deps();
    // Another project's key: the lookup is scoped to the target's project.
    const elsewhere = deps({ readKey: vi.fn(async () => null) });
    expect(await authenticateSigningKeyJwt(await sign(), TARGET, undefined, elsewhere)).toBeNull();
    // A customer IdP's kid never reaches the database.
    expect(await authenticateSigningKeyJwt(await sign({ kid: "k1" }), TARGET, undefined, d)).toBe(
      null,
    );
    expect(d.readKey).not.toHaveBeenCalled();
    expect(await authenticateSigningKeyJwt("not.a.jwt", TARGET, undefined, d)).toBeNull();
  });

  it("refuses a revoked key's token outright", async () => {
    const d = deps({ readKey: vi.fn(async () => ({ ...stored, revokedAt: new Date() })) });
    expect(await authenticateSigningKeyJwt(await sign(), TARGET, undefined, d)).toEqual({
      ok: false,
      reason: "unauthenticated",
    });
    expect(d.readCredential).not.toHaveBeenCalled();
  });

  it("refuses a token for another project's audience, or with a forged signature", async () => {
    expect(
      await authenticateSigningKeyJwt(
        await sign({ audience: signingKeyAudience("globex") }),
        TARGET,
        undefined,
        deps(),
      ),
    ).toEqual({ ok: false, reason: "unauthenticated" });
    const forger = generateSigningKey();
    const forged = await new SignJWT({ tenant: "northwind", permission_set: "shipper" })
      .setProtectedHeader({ alg: "EdDSA", kid: generated.kid })
      .setAudience(signingKeyAudience("acme-analytics"))
      .setSubject("user-17")
      .setIssuedAt(Math.floor(NOW.getTime() / 1_000))
      .setExpirationTime(Math.floor(NOW.getTime() / 1_000) + 600)
      .sign(createPrivateKey({ key: forger.privateJwk, format: "jwk" }));
    expect(await authenticateSigningKeyJwt(forged, TARGET, undefined, deps())).toEqual({
      ok: false,
      reason: "unauthenticated",
    });
  });

  it("refuses an unknown permission set, and a revoked credential", async () => {
    expect(
      await authenticateSigningKeyJwt(
        await sign(),
        TARGET,
        undefined,
        deps({ findPermissionSetId: async () => null }),
      ),
    ).toEqual({ ok: false, reason: "tenant-forbidden" });
    expect(
      await authenticateSigningKeyJwt(
        await sign(),
        TARGET,
        undefined,
        deps({ readCredential: async () => null }),
      ),
    ).toEqual({ ok: false, reason: "unauthenticated" });
  });
});
