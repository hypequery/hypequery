import {
  createLocalJWKSet,
  exportJWK,
  exportSPKI,
  generateKeyPair,
  importJWK,
  SignJWT,
} from "jose";
import { describe, expect, it } from "vitest";
import type { EmbedJwtIssuer } from "./store";
import { verifyCustomerJwt } from "./verify";

/**
 * Security assessment 2026-12: forged customer JWTs, as an attacker without
 * the customer's private key would try them. Every one must be refused, so an
 * end user can never pick their own tenant. verify.test.ts covers the claims.
 */
const NOW = new Date("2026-10-17T12:00:00Z");
const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);

const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const attacker = await generateKeyPair("RS256");
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }],
});

const issuer: EmbedJwtIssuer = {
  id: "issuer-1",
  projectId: "proj-1",
  credentialId: "cred-1",
  issuer: "https://acme.eu.auth0.com/",
  audience: "https://api.acme.example",
  jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
  algorithms: ["RS256"],
  subjectClaim: "sub",
  tenantClaim: "org_id",
  permissionSetClaim: null,
  defaultPermissionSetId: "default-set",
  constraintsClaim: null,
  maxTokenLifetimeSeconds: 3_600,
  revision: 1,
  updatedAt: NOW,
};

const claims = (tenant: unknown = "northwind") => ({
  iss: issuer.issuer,
  aud: issuer.audience,
  sub: "auth0|user-17",
  org_id: tenant,
  iat: seconds(NOW),
  exp: seconds(NOW) + 900,
});

const base64url = (value: unknown) =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

async function hmac(secret: Uint8Array, header: object, payload: object) {
  const { createHmac } = await import("node:crypto");
  const input = `${base64url(header)}.${base64url(payload)}`;
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

const refused = async (token: string) =>
  expect(await verifyCustomerJwt(token, issuer, keys, NOW)).toBeNull();

describe("forged customer JWTs", () => {
  it("accepts the genuine token the forgeries are built from", async () => {
    const token = await new SignJWT(claims())
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .sign(privateKey);
    expect(await verifyCustomerJwt(token, issuer, keys, NOW)).toMatchObject({
      tenantId: "northwind",
    });
  });

  it("refuses an unsigned token (alg: none), with or without a signature part", async () => {
    for (const alg of ["none", "None", "NONE"]) {
      const unsigned = `${base64url({ alg, kid: "k1" })}.${base64url(claims("contoso"))}`;
      await refused(`${unsigned}.`);
      await refused(unsigned);
    }
  });

  it("refuses HS256 signed with the issuer's own public key (key confusion)", async () => {
    const spki = new TextEncoder().encode(await exportSPKI(publicKey));
    const jwk = new TextEncoder().encode(JSON.stringify(await exportJWK(publicKey)));
    for (const secret of [spki, jwk]) {
      await refused(await hmac(secret, { alg: "HS256", kid: "k1" }, claims("contoso")));
    }
  });

  it("refuses a token signed by another key under the issuer's kid", async () => {
    const forged = await new SignJWT(claims("contoso"))
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .sign(attacker.privateKey);
    await refused(forged);
  });

  it("refuses a genuine token whose tenant was edited after signing", async () => {
    const genuine = await new SignJWT(claims())
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .sign(privateKey);
    const [header, , signature] = genuine.split(".");
    await refused(`${header}.${base64url(claims("contoso"))}.${signature}`);
  });

  it("refuses an algorithm the issuer doesn't allow, even with the right key", async () => {
    // A key set whose key names no algorithm, as many providers publish, so
    // only the issuer's allowlist (RS256) stands between PS256 and acceptance.
    const unpinned = createLocalJWKSet({
      keys: [{ ...(await exportJWK(publicKey)), kid: "k1" }],
    });
    const samePrivateKey = await importJWK(await exportJWK(privateKey), "PS256");
    const ps = await new SignJWT(claims())
      .setProtectedHeader({ alg: "PS256", kid: "k1" })
      .sign(samePrivateKey);
    expect(await verifyCustomerJwt(ps, issuer, unpinned, NOW)).toBeNull();
    // The same key set accepts PS256 for an issuer that allows it, so the
    // refusal above is the allowlist's.
    expect(
      await verifyCustomerJwt(ps, { ...issuer, algorithms: ["PS256"] }, unpinned, NOW),
    ).toMatchObject({ tenantId: "northwind" });
  });

  it("refuses a key embedded in the token's own header", async () => {
    const forged = await new SignJWT(claims("contoso"))
      .setProtectedHeader({
        alg: "RS256",
        kid: "k1",
        jwk: await exportJWK(attacker.publicKey),
        jku: "https://evil.example/jwks.json",
      })
      .sign(attacker.privateKey);
    await refused(forged);
  });

  it.each([
    ["a list of tenants", ["northwind", "contoso"]],
    ["an object", { id: "contoso" }],
    ["a number", 42],
    ["an empty string", ""],
    ["a wildcard", "*"],
    ["a SQL fragment", "x' OR '1'='1"],
  ])("refuses a tenant claim that is %s", async (_label, tenant) => {
    const token = await new SignJWT(claims(tenant))
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .sign(privateKey);
    await refused(token);
  });

  it("refuses a token with no exp, or one not yet valid", async () => {
    const { exp: _exp, ...noExp } = claims();
    void _exp;
    await refused(
      await new SignJWT(noExp).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(privateKey),
    );
    await refused(
      await new SignJWT({ ...claims(), nbf: seconds(NOW) + 600 })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .sign(privateKey),
    );
  });
});
