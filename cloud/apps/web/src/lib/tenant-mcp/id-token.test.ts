import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { describe, expect, it } from "vitest";
import { verifyTenantIdToken } from "./id-token";

const keyPair = await generateKeyPair("RS256");
const otherKeys = await generateKeyPair("RS256");
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "RS256" }],
});
const ISSUER = "https://acme.eu.auth0.com/";
const CLIENT = "cloud-client";
const expected = { issuer: ISSUER, clientId: CLIENT, algorithms: ["RS256"], nonce: "n-1" };
const mapping = {
  subjectClaim: "sub",
  tenantClaim: "org_id",
  permissionSetClaim: "hq_set",
  defaultPermissionSetId: "set-default",
  constraintsClaim: null,
};

function idToken(
  claims: JWTPayload = {},
  options: { audience?: string | string[]; key?: CryptoKey; issuedAt?: number } = {},
) {
  return new SignJWT({ org_id: "northwind", nonce: "n-1", email: "ann@northwind.test", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(options.audience ?? CLIENT)
    .setSubject("auth0|ann")
    .setIssuedAt(options.issuedAt)
    .setExpirationTime("10m")
    .sign(options.key ?? keyPair.privateKey);
}

describe("tenant sign-in ID tokens", () => {
  it("reads the user, tenant and permission set with the issuer's mapping", async () => {
    expect(
      await verifyTenantIdToken(await idToken({ hq_set: "viewer" }), expected, mapping, keys),
    ).toEqual({
      subject: "auth0|ann",
      tenantId: "northwind",
      permissionSetName: "viewer",
      constraints: [],
      label: "ann@northwind.test",
    });
  });

  it.each([
    ["another signer", async () => idToken({}, { key: otherKeys.privateKey })],
    ["another audience", async () => idToken({}, { audience: "someone-else" })],
    ["several audiences without azp", async () => idToken({}, { audience: [CLIENT, "api"] })],
    ["a foreign azp", async () => idToken({ azp: "someone-else" })],
    ["the wrong nonce", async () => idToken({ nonce: "n-2" })],
    ["no nonce", async () => idToken({ nonce: undefined })],
    ["no tenant", async () => idToken({ org_id: undefined })],
    ["an old token", async () => idToken({}, { issuedAt: Math.floor(Date.now() / 1_000) - 3_600 })],
  ])("refuses %s", async (_, make) => {
    expect(await verifyTenantIdToken(await make(), expected, mapping, keys)).toBeNull();
  });

  it("says when the provider's keys couldn't be read, which refuses nobody", async () => {
    const token = await idToken();
    const unreachable = async () => {
      throw new Error("The key set is unavailable.");
    };
    expect(await verifyTenantIdToken(token, expected, mapping, unreachable)).toBe(
      "keys-unavailable",
    );
    // Signed with a key the published set doesn't have yet.
    expect(
      await verifyTenantIdToken(token, expected, mapping, createLocalJWKSet({ keys: [] })),
    ).toBe("keys-unavailable");
  });

  it("accepts several audiences when azp names us, and skips the nonce on refresh", async () => {
    const token = await idToken({ azp: CLIENT, nonce: undefined }, { audience: [CLIENT, "api"] });
    expect(
      await verifyTenantIdToken(token, { ...expected, nonce: null }, mapping, keys),
    ).toMatchObject({ subject: "auth0|ann" });
  });

  it("refuses an algorithm the provider wasn't configured with", async () => {
    expect(
      await verifyTenantIdToken(
        await idToken(),
        { ...expected, algorithms: ["ES256"] },
        mapping,
        keys,
      ),
    ).toBeNull();
  });
});
