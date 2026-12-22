import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import type { EmbedJwtIssuer } from "./store";
import { extractCustomerJwtBearer, verifyCustomerJwt, verifyCustomerJwtWithReason } from "./verify";

const NOW = new Date("2026-10-17T12:00:00Z");
const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);

const { publicKey, privateKey } = await generateKeyPair("RS256");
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
  algorithms: ["ES256", "RS256"],
  subjectClaim: "sub",
  tenantClaim: "https://acme.example/org_id",
  permissionSetClaim: "https://acme.example/hq_set",
  defaultPermissionSetId: "default-set",
  constraintsClaim: "https://acme.example/hq_constraints",
  maxTokenLifetimeSeconds: 3_600,
  revision: 1,
  updatedAt: NOW,
};

async function sign(
  claims: Record<string, unknown> = {},
  {
    alg = "RS256",
    key = privateKey as CryptoKey | Uint8Array,
    iss = issuer.issuer,
    aud = issuer.audience,
    iat = seconds(NOW),
    exp = seconds(NOW) + 900,
  } = {},
) {
  return new SignJWT({ "https://acme.example/org_id": "northwind", ...claims })
    .setProtectedHeader({ alg, kid: "k1" })
    .setIssuer(iss)
    .setAudience(aud)
    .setSubject("auth0|user-17")
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(key);
}

describe("customer JWT verification", () => {
  it("maps the configured claims, falling back to the default permission set", async () => {
    expect(await verifyCustomerJwt(await sign(), issuer, keys, NOW)).toEqual({
      subject: "auth0|user-17",
      tenantId: "northwind",
      permissionSetName: null,
      constraints: [],
    });
    expect(
      await verifyCustomerJwt(
        await sign({
          "https://acme.example/hq_set": "shipper",
          "https://acme.example/hq_constraints": [
            { filter: "account_id", operator: "eq", value: 42 },
          ],
        }),
        issuer,
        keys,
        NOW,
      ),
    ).toMatchObject({
      permissionSetName: "shipper",
      constraints: [{ filter: "account_id", value: 42 }],
    });
  });

  it.each([
    ["another issuer", { iss: "https://evil.example/" }],
    ["another audience", { aud: "https://other.example" }],
    ["an expired token", { exp: seconds(NOW) - 120, iat: seconds(NOW) - 900 }],
    ["a lifetime over the configured maximum", { exp: seconds(NOW) + 7_200 }],
    // A far-future iat would otherwise make exp − iat look short.
    [
      "an iat in the future",
      { iat: seconds(NOW) + 31_536_000 - 60, exp: seconds(NOW) + 31_536_000 },
    ],
  ])("refuses %s", async (_, options) => {
    expect(await verifyCustomerJwt(await sign({}, options), issuer, keys, NOW)).toBeNull();
  });

  it("refuses a symmetric signature even with a matching kid", async () => {
    const token = await sign({}, { alg: "HS256", key: new TextEncoder().encode("x".repeat(32)) });
    expect(await verifyCustomerJwt(token, issuer, keys, NOW)).toBeNull();
  });

  it.each([
    ["no tenant claim", { "https://acme.example/org_id": undefined }],
    ["a malformed tenant", { "https://acme.example/org_id": "north wind" }],
    ["a malformed permission set name", { "https://acme.example/hq_set": "Shipper Set" }],
    [
      "constraints that don't parse",
      { "https://acme.example/hq_constraints": [{ filter: "x", operator: "like", value: "%" }] },
    ],
  ])("refuses %s rather than widen access", async (_, claims) => {
    expect(await verifyCustomerJwt(await sign(claims), issuer, keys, NOW)).toBeNull();
  });

  it("refuses a token that names no set when there's no default", async () => {
    expect(
      await verifyCustomerJwt(await sign(), { ...issuer, defaultPermissionSetId: null }, keys, NOW),
    ).toBeNull();
  });

  it("names why a token signed by the project's keys was refused", async () => {
    const reason = async (token: string) => {
      const verified = await verifyCustomerJwtWithReason(token, issuer, keys, NOW);
      return verified.ok ? "ok" : (verified.refusal?.code ?? null);
    };
    expect(await reason(await sign({}, { exp: seconds(NOW) - 120, iat: seconds(NOW) - 600 }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
    );
    expect(await reason(await sign({}, { iss: "https://other.example/" }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_ISSUER_MISMATCH",
    );
    expect(await reason(await sign({}, { aud: "https://other.example" }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_AUDIENCE_MISMATCH",
    );
    expect(await reason(await sign({}, { exp: seconds(NOW) + 7_200 }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_LIFETIME_TOO_LONG",
    );
    expect(await reason(await sign({}, { iat: seconds(NOW) + 600 }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_NOT_YET_VALID",
    );
    expect(await reason(await sign({ "https://acme.example/org_id": "" }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_TENANT_CLAIM_INVALID",
    );
    expect(await reason(await sign({ "https://acme.example/hq_set": 7 }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_PERMISSION_SET_CLAIM_INVALID",
    );
    expect(await reason(await sign({ "https://acme.example/hq_constraints": "nope" }))).toBe(
      "HQ_CLOUD_ACCESS_TOKEN_CONSTRAINTS_INVALID",
    );
    const noExpiry = await new SignJWT({ "https://acme.example/org_id": "northwind" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(issuer.issuer)
      .setAudience(issuer.audience)
      .setSubject("auth0|user-17")
      .sign(privateKey);
    expect(await reason(noExpiry)).toBe("HQ_CLOUD_ACCESS_TOKEN_EXPIRY_MISSING");
    // The verified payload's tenant and subject come with the refusal, for the log.
    const expired = await verifyCustomerJwtWithReason(
      await sign({}, { exp: seconds(NOW) - 120, iat: seconds(NOW) - 600 }),
      issuer,
      keys,
      NOW,
    );
    expect(expired).toEqual({
      ok: false,
      refusal: {
        code: "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
        subject: "auth0|user-17",
        tenantId: "northwind",
      },
    });
  });

  it("names nothing for a token whose signature didn't verify, even if expired", async () => {
    const { privateKey: stranger } = await generateKeyPair("RS256");
    for (const token of [
      await sign({}, { key: stranger as CryptoKey }),
      await sign(
        {},
        { key: stranger as CryptoKey, exp: seconds(NOW) - 120, iat: seconds(NOW) - 600 },
      ),
      await sign({}, { key: stranger as CryptoKey, iss: "https://other.example/" }),
      "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.",
    ]) {
      expect(await verifyCustomerJwtWithReason(token, issuer, keys, NOW)).toEqual({
        ok: false,
        refusal: null,
      });
    }
  });

  it("recognises only compact JWT bearers", () => {
    expect(extractCustomerJwtBearer("Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln")).toBe(
      "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
    );
    expect(extractCustomerJwtBearer("Bearer hqgw_v1_abc")).toBeNull();
    expect(extractCustomerJwtBearer("Bearer eyJa.b.c, Bearer eyJa.b.c")).toBeNull();
    expect(extractCustomerJwtBearer(null)).toBeNull();
  });
});
