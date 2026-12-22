import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pkceS256Challenge } from "@/lib/secrets/pkce";
import {
  constantTimeEqual,
  hashTenantMcpSecret,
  isTenantMcpSecret,
  issueTenantMcpSecret,
  upstreamRequestSecrets,
} from "./tokens";

describe("tenant MCP secrets", () => {
  // Stored digests depend on these exact bytes: a change here orphans every live
  // token, code, client secret and sign-in.
  it.each([
    ["access", "hqmcu_", "aca53b7b838b9c08f30b718393eb15b24b16e5efb92311a0337632a697db2e0c"],
    ["refresh", "hqmcr_", "891859ada9a139900334522cf6ac1f160ce200e5aaedfde306b55ebdfe07e7d8"],
    ["code", "hqmcc_", "6a114eeea76178fe3ebee5656b336d31def1e853d0e0c7d96de35392fd14759e"],
    ["clientSecret", "hqmcs_", "62c4d31218abb6dca03f4bef505a7836b1913c7db969e73226ed608708f6b29f"],
    ["browser", "hqmcb_", "b112c87483f0738da2629998341aac05553a3c760b1236839888e276c0fbe641"],
    ["upstreamState", "hqmcx_", "89c220d13a2dcc5af83170ff4ca60acee53e9d7dc7ee0fdfce97904ae7edf8db"],
  ] as const)("keeps the %s format and stored digest (known answer)", (kind, prefix, digest) => {
    const issued = issueTenantMcpSecret(kind, new Uint8Array(32).fill(7));
    expect(issued.secret).toBe(`${prefix}BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc`);
    expect(issued.hash).toBe(digest);
    expect(hashTenantMcpSecret(kind, issued.secret)).toBe(
      createHash("sha256")
        .update(`hypequery:tenant-mcp:${kind}:v1\0`)
        .update(issued.secret)
        .digest("hex"),
    );
  });

  it("issues prefixed random secrets and stores only a kind-bound hash", () => {
    const access = issueTenantMcpSecret("access");
    expect(access.secret).toMatch(/^hqmcu_[A-Za-z0-9_-]{43}$/);
    expect(access.hash).toBe(hashTenantMcpSecret("access", access.secret));
    expect(access.hash).not.toContain(access.secret);
    // The same value hashed as another kind matches nothing.
    expect(hashTenantMcpSecret("refresh", access.secret)).not.toBe(access.hash);
    expect(issueTenantMcpSecret("access").secret).not.toBe(access.secret);
  });

  it("recognises each kind only by its own prefix and length", () => {
    const refresh = issueTenantMcpSecret("refresh").secret;
    expect(isTenantMcpSecret("refresh", refresh)).toBe(true);
    expect(isTenantMcpSecret("access", refresh)).toBe(false);
    expect(isTenantMcpSecret("refresh", `${refresh}x`)).toBe(false);
    expect(() => issueTenantMcpSecret("code", new Uint8Array(16))).toThrow();
  });

  it("compares in constant time and still tells values apart", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});

describe("upstream request secrets", () => {
  it("derives the provider round trip's verifier and nonce from state and a server key", () => {
    const one = upstreamRequestSecrets("server-key-1", "state-a");
    expect(upstreamRequestSecrets("server-key-1", "state-a")).toEqual(one);
    expect(one.codeChallenge).toBe(pkceS256Challenge(one.codeVerifier));
    expect(upstreamRequestSecrets("server-key-2", "state-a").codeVerifier).not.toBe(
      one.codeVerifier,
    );
    expect(upstreamRequestSecrets("server-key-1", "state-b").nonce).not.toBe(one.nonce);
    expect(one.codeVerifier).not.toBe(one.nonce);
  });
});
