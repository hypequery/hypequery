import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/http/public-https-get", () => ({ publicHttpsGet: vi.fn() }));

import { createJwksCache } from "./jwks";

async function keyPair(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}

async function header(kid: string, privateKey: CryptoKey) {
  const token = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid }).sign(privateKey);
  return { header: { alg: "RS256", kid }, token: { payload: "", signature: "" }, raw: token };
}

describe("customer JWKS cache", () => {
  it("fetches once, then serves from cache until the TTL passes", async () => {
    const one = await keyPair("one");
    const fetchJwks = vi.fn(async () => JSON.stringify({ keys: [one.jwk] }));
    let clock = 0;
    const keysFor = createJwksCache({ fetchJwks, now: () => clock });
    const resolve = keysFor("https://idp.example.com/jwks.json");
    const { header: h } = await header("one", one.privateKey);

    await resolve(h as never, {} as never);
    await resolve(h as never, {} as never);
    expect(fetchJwks).toHaveBeenCalledTimes(1);
    clock = 11 * 60 * 1_000;
    await resolve(h as never, {} as never);
    expect(fetchJwks).toHaveBeenCalledTimes(2);
  });

  it("refetches for an unknown key after the cooldown, so provider rotation works", async () => {
    const one = await keyPair("one");
    const two = await keyPair("two");
    let served = [one.jwk];
    const fetchJwks = vi.fn(async () => JSON.stringify({ keys: served }));
    let clock = 0;
    const resolve = createJwksCache({ fetchJwks, now: () => clock })(
      "https://idp.example.com/jwks.json",
    );
    await resolve({ alg: "RS256", kid: "one" } as never, {} as never);

    served = [one.jwk, two.jwk];
    // Within the cooldown an unknown kid doesn't trigger a fetch.
    clock = 5_000;
    await expect(resolve({ alg: "RS256", kid: "two" } as never, {} as never)).rejects.toThrow();
    expect(fetchJwks).toHaveBeenCalledTimes(1);
    clock = 31_000;
    await expect(resolve({ alg: "RS256", kid: "two" } as never, {} as never)).resolves.toBeTruthy();
    expect(fetchJwks).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good keys through a provider outage, backing off between attempts", async () => {
    const one = await keyPair("one");
    let up = true;
    const fetchJwks = vi.fn(async () => {
      if (!up) throw new Error("down");
      return JSON.stringify({ keys: [one.jwk] });
    });
    let clock = 0;
    const resolve = createJwksCache({ fetchJwks, now: () => clock })(
      "https://idp.example.com/jwks.json",
    );
    await resolve({ alg: "RS256", kid: "one" } as never, {} as never);

    up = false;
    clock = 11 * 60 * 1_000;
    await expect(resolve({ alg: "RS256", kid: "one" } as never, {} as never)).resolves.toBeTruthy();
    expect(fetchJwks).toHaveBeenCalledTimes(2);
    // Within the backoff, no new attempt; still served from the last good set.
    clock += 5_000;
    await expect(resolve({ alg: "RS256", kid: "one" } as never, {} as never)).resolves.toBeTruthy();
    expect(fetchJwks).toHaveBeenCalledTimes(2);
    // Past the grace period nothing stale is trusted.
    clock = 25 * 60 * 60 * 1_000;
    await expect(resolve({ alg: "RS256", kid: "one" } as never, {} as never)).rejects.toThrow();
  });

  it("shares one fetch between concurrent first uses", async () => {
    const one = await keyPair("one");
    const fetchJwks = vi.fn(async () => JSON.stringify({ keys: [one.jwk] }));
    const resolve = createJwksCache({ fetchJwks })("https://idp.example.com/jwks.json");
    await Promise.all(
      Array.from({ length: 5 }, () => resolve({ alg: "RS256", kid: "one" } as never, {} as never)),
    );
    expect(fetchJwks).toHaveBeenCalledTimes(1);
  });

  it("refuses a key set carrying private or symmetric keys", async () => {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    const leaked = { ...(await exportJWK(privateKey)), kid: "one" };
    const resolve = createJwksCache({ fetchJwks: async () => JSON.stringify({ keys: [leaked] }) })(
      "https://idp.example.com/jwks.json",
    );
    await expect(resolve({ alg: "RS256", kid: "one" } as never, {} as never)).rejects.toThrow(
      "private or symmetric",
    );
    const symmetric = createJwksCache({
      fetchJwks: async () => JSON.stringify({ keys: [{ kty: "oct", k: "c2VjcmV0", kid: "one" }] }),
    })("https://idp.example.com/jwks2.json");
    await expect(symmetric({ alg: "HS256", kid: "one" } as never, {} as never)).rejects.toThrow();
  });
});
