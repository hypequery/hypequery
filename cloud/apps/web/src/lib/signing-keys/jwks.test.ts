import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { handleSigningKeysJwksRequest } from "./jwks";

const target = { project: "acme:analytics", environment: "production" };

describe("signing-key JWKS (decision 0019 §15)", () => {
  it("lists the target's active keys as public Ed25519 JWKs, cacheable briefly", async () => {
    const pair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const { x } = await exportJWK(pair.publicKey);
    const readKeys = vi.fn(async () => [{ kid: "hqsk_aaaaaaaaaaaaaaaaaaaaaa", publicKey: x! }]);
    const response = await handleSigningKeysJwksRequest(
      new Request("https://acme.hypequery.app/.well-known/jwks.json"),
      target,
      readKeys,
    );
    expect(readKeys).toHaveBeenCalledWith(target);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const jwks = (await response.json()) as { keys: Record<string, unknown>[] };
    expect(jwks).toEqual({
      keys: [
        {
          kty: "OKP",
          crv: "Ed25519",
          x,
          kid: "hqsk_aaaaaaaaaaaaaaaaaaaaaa",
          alg: "EdDSA",
          use: "sig",
        },
      ],
    });
    // Never a private member.
    expect(JSON.stringify(jwks)).not.toContain('"d"');
    // A customer's service verifies a token its backend signed with this document.
    const token = await new SignJWT({ tenant: "northwind" })
      .setProtectedHeader({ alg: "EdDSA", kid: "hqsk_aaaaaaaaaaaaaaaaaaaaaa" })
      .sign(pair.privateKey);
    const verify = createLocalJWKSet(jwks as never);
    await expect(
      import("jose").then(({ jwtVerify }) => jwtVerify(token, verify)),
    ).resolves.toMatchObject({ payload: { tenant: "northwind" } });
  });

  it("lists none for a project without active keys, answers preflights, refuses writes", async () => {
    const none = await handleSigningKeysJwksRequest(
      new Request("https://acme.hypequery.app/.well-known/jwks.json"),
      target,
      async () => [],
    );
    expect(await none.json()).toEqual({ keys: [] });
    const readKeys = vi.fn(async () => []);
    const preflight = await handleSigningKeysJwksRequest(
      new Request("https://acme.hypequery.app/.well-known/jwks.json", { method: "OPTIONS" }),
      target,
      readKeys,
    );
    expect(preflight.status).toBe(204);
    const post = await handleSigningKeysJwksRequest(
      new Request("https://acme.hypequery.app/.well-known/jwks.json", { method: "POST" }),
      target,
      readKeys,
    );
    expect(post.status).toBe(405);
    expect(readKeys).not.toHaveBeenCalled();
  });
});
