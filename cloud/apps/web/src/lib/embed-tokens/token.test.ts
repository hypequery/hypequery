import { SignJWT, base64url } from "jose";
import { describe, expect, it } from "vitest";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import {
  embedTokenAudience,
  extractEmbedBearerToken,
  signEmbedToken,
  verifyEmbedToken,
} from "./token";

const NOW = new Date("2026-10-17T12:00:00Z");
const TARGET = { project: "acme-analytics", environment: "production" };
const CREDENTIAL_ID = "4c1f8a52-8f1e-4c4f-9a83-0d7c5f0b9e11";
const key = (byte: number) => new Uint8Array(32).fill(byte);
const KEYS: EmbedSigningKeys = { currentKeyId: "k2", keys: new Map([["k2", key(2)]]) };

const claims = {
  credentialId: CREDENTIAL_ID,
  target: TARGET,
  subject: "user-17",
  tenantId: "northwind",
  permissionSetId: "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b",
  constraints: [{ filter: "account_id", operator: "eq" as const, value: 42 }],
};

async function mint(keys = KEYS, ttlSeconds = 600, now = NOW) {
  return (await signEmbedToken(claims, keys, { now, ttlSeconds })).token;
}

const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1_000);

describe("embed tokens", () => {
  it("round-trips the end user, tenant and constraints for its target", async () => {
    const minted = await signEmbedToken(claims, KEYS, { now: NOW, ttlSeconds: 600 });
    expect(minted.token.startsWith("hqemb_v1_")).toBe(true);
    expect(minted.expiresAt).toEqual(at(600));
    expect(await verifyEmbedToken(minted.token, TARGET, KEYS, at(10))).toEqual({
      ...claims,
      expiresAt: at(600),
    });
  });

  it("refuses an expired token", async () => {
    const token = await mint(KEYS, 60);
    expect(await verifyEmbedToken(token, TARGET, KEYS, at(60 + 31))).toBeNull();
  });

  it.each([
    ["a target that is not a project's", { ...TARGET, environment: "staging" }],
    ["another project", { ...TARGET, project: "globex-analytics" }],
  ])("refuses a token presented to %s (wrong audience)", async (_, elsewhere) => {
    expect(await verifyEmbedToken(await mint(), elsewhere, KEYS, NOW)).toBeNull();
  });

  it("refuses a token whose constraints or tenant were edited after signing", async () => {
    const token = await mint();
    const [header, payload, signature] = token.slice("hqemb_v1_".length).split(".");
    const decoded = JSON.parse(new TextDecoder().decode(base64url.decode(payload!)));
    for (const tamper of [
      { ...decoded, hq: { ...decoded.hq, cst: [] } },
      { ...decoded, hq: { ...decoded.hq, tid: "globex" } },
    ]) {
      const forged = `hqemb_v1_${header}.${base64url.encode(JSON.stringify(tamper))}.${signature}`;
      expect(await verifyEmbedToken(forged, TARGET, KEYS, NOW)).toBeNull();
    }
  });

  it("refuses a token signed with a key the gateway doesn't hold", async () => {
    const foreign: EmbedSigningKeys = { currentKeyId: "k2", keys: new Map([["k2", key(9)]]) };
    expect(await verifyEmbedToken(await mint(foreign), TARGET, KEYS, NOW)).toBeNull();
  });

  it("keeps verifying the previous key during rotation, and stops once it's removed", async () => {
    const old: EmbedSigningKeys = { currentKeyId: "k1", keys: new Map([["k1", key(1)]]) };
    const rotating: EmbedSigningKeys = {
      currentKeyId: "k2",
      keys: new Map([
        ["k1", key(1)],
        ["k2", key(2)],
      ]),
    };
    const token = await mint(old);
    expect(await verifyEmbedToken(token, TARGET, rotating, NOW)).not.toBeNull();
    expect(await verifyEmbedToken(token, TARGET, KEYS, NOW)).toBeNull();
  });

  it("refuses a token outliving the fifteen-minute maximum, whatever its exp says", async () => {
    const jwt = await new SignJWT({
      hq: { v: 1, cid: CREDENTIAL_ID, tid: "northwind", cst: [] },
    })
      .setProtectedHeader({ alg: "HS256", typ: "hq-embed+jwt", kid: "k2" })
      .setIssuer("hypequery-cloud")
      .setAudience(embedTokenAudience(TARGET))
      .setSubject("user-17")
      .setJti("jti")
      .setIssuedAt(Math.floor(NOW.getTime() / 1_000))
      .setExpirationTime(Math.floor(NOW.getTime() / 1_000) + 86_400)
      .sign(key(2));
    expect(await verifyEmbedToken(`hqemb_v1_${jwt}`, TARGET, KEYS, at(3_600))).toBeNull();
  });

  it("refuses an unsigned token and a different token type", async () => {
    const none = `${base64url.encode(JSON.stringify({ alg: "none", typ: "hq-embed+jwt" }))}.${base64url.encode(
      JSON.stringify({ sub: "user-17" }),
    )}.`;
    expect(await verifyEmbedToken(`hqemb_v1_${none}`, TARGET, KEYS, NOW)).toBeNull();

    const otherType = await new SignJWT({ hq: { v: 1, cid: CREDENTIAL_ID, tid: "x", cst: [] } })
      .setProtectedHeader({ alg: "HS256", typ: "JWT", kid: "k2" })
      .setIssuer("hypequery-cloud")
      .setAudience(embedTokenAudience(TARGET))
      .setSubject("user-17")
      .setJti("jti")
      .setIssuedAt(Math.floor(NOW.getTime() / 1_000))
      .setExpirationTime("10m")
      .sign(key(2));
    expect(await verifyEmbedToken(`hqemb_v1_${otherType}`, TARGET, KEYS, NOW)).toBeNull();
  });

  it("refuses lifetimes outside one to fifteen minutes when minting", async () => {
    await expect(mint(KEYS, 59)).rejects.toThrow(RangeError);
    await expect(mint(KEYS, 901)).rejects.toThrow(RangeError);
  });

  it("extracts only well-formed embed bearer tokens", async () => {
    const token = await mint();
    expect(extractEmbedBearerToken(`Bearer ${token}`)).toBe(token);
    expect(extractEmbedBearerToken(`Bearer ${token}, Bearer ${token}`)).toBeNull();
    expect(extractEmbedBearerToken("Bearer hqgw_v1_abc")).toBeNull();
    expect(extractEmbedBearerToken(null)).toBeNull();
  });
});
