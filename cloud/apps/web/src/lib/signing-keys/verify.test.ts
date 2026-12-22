import { createPrivateKey } from "node:crypto";
import { generateKeyPair, importJWK, SignJWT, UnsecuredJWT } from "jose";
import { describe, expect, it } from "vitest";
import {
  generateSigningKey,
  managedPrivateKeyJson,
  publicSigningJwk,
  signingKeyAudience,
  signingKeyIdOf,
  verifySigningKeyJwt,
} from "./verify";

const NOW = new Date("2026-11-13T12:00:00Z");
const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);
const AUDIENCE = signingKeyAudience("acme-analytics");

const generated = generateSigningKey();
const stored = { kid: generated.kid, publicKey: generated.publicKey };
const privateKey = createPrivateKey({ key: generated.privateJwk, format: "jwk" });
const other = generateSigningKey();
const otherPrivateKey = createPrivateKey({ key: other.privateJwk, format: "jwk" });

async function sign(
  claims: Record<string, unknown> = {},
  {
    alg = "EdDSA",
    kid = generated.kid,
    key = privateKey as Parameters<SignJWT["sign"]>[0],
    aud = AUDIENCE,
    iat = seconds(NOW),
    exp = seconds(NOW) + 600,
    sub = "user-17" as string | null,
  } = {},
) {
  const jwt = new SignJWT({ tenant: "northwind", permission_set: "shipper", ...claims })
    .setProtectedHeader({ alg, kid })
    .setAudience(aud)
    .setIssuedAt(iat)
    .setExpirationTime(exp);
  if (sub !== null) jwt.setSubject(sub);
  return jwt.sign(key);
}

describe("managed signing keys", () => {
  it("generates an Ed25519 pair whose private key is a self-describing JWK", () => {
    expect(generated.kid).toMatch(/^hqsk_[A-Za-z0-9_-]{22}$/);
    expect(generated.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generated.privateJwk).toMatchObject({
      kty: "OKP",
      crv: "Ed25519",
      x: generated.publicKey,
      kid: generated.kid,
      alg: "EdDSA",
    });
    expect(generated.privateJwk.d).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(other.kid).not.toBe(generated.kid);
    expect(publicSigningJwk(stored)).not.toHaveProperty("d");
  });

  it("adds the project and endpoint to the one-time private key JSON, which still imports", async () => {
    const json = managedPrivateKeyJson(generated.privateJwk, {
      protocolName: "acme:analytics",
      endpointOrigin: "https://acme-analytics.hypequery.app",
    });
    expect(json).toEqual({
      ...generated.privateJwk,
      hq_project: "acme:analytics",
      hq_endpoint: "https://acme-analytics.hypequery.app",
    });
    // The audience a minter derives from it is the one the app checks.
    expect(`hypequery-agent:${json.hq_project}`).toBe(signingKeyAudience("acme:analytics"));
    // Node and jose both read it as the same Ed25519 key, ignoring the app's members.
    const parsed = JSON.parse(JSON.stringify(json));
    const viaNode = createPrivateKey({ key: parsed, format: "jwk" });
    expect(viaNode.export({ format: "jwk" })).toMatchObject({ d: generated.privateJwk.d });
    const token = await new SignJWT({ tenant: "northwind" })
      .setProtectedHeader({ alg: "EdDSA", kid: json.kid })
      .sign(await importJWK(parsed, "EdDSA"));
    expect(signingKeyIdOf(token)).toBe(generated.kid);
    // Nothing of it is in what the app stores or publishes.
    expect(publicSigningJwk(stored)).not.toHaveProperty("hq_project");
  });

  it("reads a managed key id from a token's header, and nothing else", async () => {
    expect(signingKeyIdOf(await sign())).toBe(generated.kid);
    expect(signingKeyIdOf(await sign({}, { kid: "k1" }))).toBeNull();
    expect(signingKeyIdOf("not-a-jwt")).toBeNull();
  });
});

describe("managed-key token verification", () => {
  it("returns the tenant, subject, permission set and constraints", async () => {
    const constraints = [{ filter: "region", operator: "eq", value: "EU" }];
    expect(await verifySigningKeyJwt(await sign({ constraints }), stored, AUDIENCE, NOW)).toEqual({
      subject: "user-17",
      tenantId: "northwind",
      permissionSetName: "shipper",
      constraints,
    });
  });

  it("accepts the RFC 9864 Ed25519 algorithm name for the same key", async () => {
    expect(
      await verifySigningKeyJwt(await sign({}, { alg: "Ed25519" }), stored, AUDIENCE, NOW),
    ).not.toBeNull();
  });

  it("refuses a token whose kid isn't the key's", async () => {
    expect(
      await verifySigningKeyJwt(await sign({}, { kid: other.kid }), stored, AUDIENCE, NOW),
    ).toBeNull();
  });

  it("refuses another key's signature under this key's kid", async () => {
    expect(
      await verifySigningKeyJwt(await sign({}, { key: otherPrivateKey }), stored, AUDIENCE, NOW),
    ).toBeNull();
  });

  it("refuses another project's audience", async () => {
    const token = await sign({}, { aud: signingKeyAudience("globex") });
    expect(await verifySigningKeyJwt(token, stored, AUDIENCE, NOW)).toBeNull();
  });

  it("refuses an expired token", async () => {
    const token = await sign({}, { iat: seconds(NOW) - 900, exp: seconds(NOW) - 60 });
    expect(await verifySigningKeyJwt(token, stored, AUDIENCE, NOW)).toBeNull();
  });

  it("refuses a lifetime over 15 minutes, and a future iat that would stretch it", async () => {
    const long = await sign({}, { exp: seconds(NOW) + 15 * 60 + 1 });
    expect(await verifySigningKeyJwt(long, stored, AUDIENCE, NOW)).toBeNull();
    const exact = await sign({}, { exp: seconds(NOW) + 15 * 60 });
    expect(await verifySigningKeyJwt(exact, stored, AUDIENCE, NOW)).not.toBeNull();
    const future = await sign({}, { iat: seconds(NOW) + 600, exp: seconds(NOW) + 1_200 });
    expect(await verifySigningKeyJwt(future, stored, AUDIENCE, NOW)).toBeNull();
  });

  it("requires sub, iat, exp, tenant and permission set", async () => {
    const noIat = await new SignJWT({ tenant: "northwind", permission_set: "shipper" })
      .setProtectedHeader({ alg: "EdDSA", kid: generated.kid })
      .setAudience(AUDIENCE)
      .setSubject("user-17")
      .setExpirationTime(seconds(NOW) + 600)
      .sign(privateKey);
    expect(await verifySigningKeyJwt(noIat, stored, AUDIENCE, NOW)).toBeNull();
    expect(
      await verifySigningKeyJwt(await sign({}, { sub: null }), stored, AUDIENCE, NOW),
    ).toBeNull();
    expect(
      await verifySigningKeyJwt(await sign({ tenant: undefined }), stored, AUDIENCE, NOW),
    ).toBeNull();
    expect(
      await verifySigningKeyJwt(await sign({ permission_set: undefined }), stored, AUDIENCE, NOW),
    ).toBeNull();
    expect(
      await verifySigningKeyJwt(await sign({ constraints: "all" }), stored, AUDIENCE, NOW),
    ).toBeNull();
  });

  it("refuses alg none and symmetric algorithms, even keyed with the public key", async () => {
    const unsigned = new UnsecuredJWT({ tenant: "northwind", permission_set: "shipper" })
      .setAudience(AUDIENCE)
      .setSubject("user-17")
      .setIssuedAt(seconds(NOW))
      .setExpirationTime(seconds(NOW) + 600)
      .encode();
    // UnsecuredJWT has no kid; add one so only the algorithm is wrong.
    const [, payload] = unsigned.split(".");
    const header = Buffer.from(JSON.stringify({ alg: "none", kid: generated.kid })).toString(
      "base64url",
    );
    expect(await verifySigningKeyJwt(`${header}.${payload}.`, stored, AUDIENCE, NOW)).toBeNull();

    const hmacKey = new TextEncoder().encode(generated.publicKey);
    const hs256 = await sign({}, { alg: "HS256", key: hmacKey });
    expect(await verifySigningKeyJwt(hs256, stored, AUDIENCE, NOW)).toBeNull();

    const { privateKey: es256 } = await generateKeyPair("ES256");
    expect(
      await verifySigningKeyJwt(
        await sign({}, { alg: "ES256", key: es256 }),
        stored,
        AUDIENCE,
        NOW,
      ),
    ).toBeNull();
  });

  it("refuses a malformed stored public key", async () => {
    expect(
      await verifySigningKeyJwt(await sign(), { ...stored, publicKey: "short" }, AUDIENCE, NOW),
    ).toBeNull();
  });
});
