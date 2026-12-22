import { describe, expect, it, vi } from "vitest";
import { EmbedClient } from "./client";
import { tokenScope } from "./token-scope";

/** An unsigned JWT with these claims: the client never verifies, only compares. */
function jwt(claims: Record<string, unknown>) {
  const part = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

/** A client whose every request mints the next token: each is already due for refresh. */
function clientMinting(tokens: string[]) {
  const queue = [...tokens];
  const client = new EmbedClient({
    baseUrl: "https://acme.example",
    getToken: async () => ({ token: queue.shift()!, expiresAt: new Date().toISOString() }),
    fetch: async () => new Response("{}", { status: 200 }),
  });
  const changed = vi.fn();
  client.onIdentityChange(changed);
  return { client, changed, request: () => client.request("/embed/usage") };
}

const claims = {
  sub: "user-1",
  tenant: "acme",
  permissionSet: "customers",
  attributes: { region: "eu" },
};

describe("tokenScope", () => {
  it("ignores the claims that change on every mint", () => {
    expect(tokenScope(jwt({ ...claims, exp: 1, iat: 1, jti: "a" }))).toBe(
      tokenScope(
        jwt({
          attributes: { region: "eu" },
          permissionSet: "customers",
          tenant: "acme",
          sub: "user-1",
          exp: 2,
          iat: 2,
          nbf: 2,
          jti: "b",
        }),
      ),
    );
  });

  it("changes with the person, tenant, permission set or attributes", () => {
    const base = tokenScope(jwt(claims));
    expect(tokenScope(jwt({ ...claims, sub: "user-2" }))).not.toBe(base);
    expect(tokenScope(jwt({ ...claims, tenant: "globex" }))).not.toBe(base);
    expect(tokenScope(jwt({ ...claims, permissionSet: "admins" }))).not.toBe(base);
    expect(tokenScope(jwt({ ...claims, attributes: { region: "us" } }))).not.toBe(base);
  });

  it("is the token itself when it can't be read", () => {
    expect(tokenScope("hqemb_opaque")).toBe("hqemb_opaque");
    expect(tokenScope("a.not-base64-json.c")).toBe("a.not-base64-json.c");
  });
});

describe("the scope a client's token gives", () => {
  it("stays the same across refreshes of a JWT with the same claims", async () => {
    const { client, changed, request } = clientMinting([
      jwt({ ...claims, exp: 1, jti: "a" }),
      jwt({ ...claims, exp: 2, jti: "b" }),
    ]);
    await request();
    await request();
    expect(client.identityVersion).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("changes when the tenant or permission set does, for the same person", async () => {
    const { client, changed, request } = clientMinting([
      jwt(claims),
      jwt({ ...claims, tenant: "globex" }),
      jwt({ ...claims, tenant: "globex", permissionSet: "admins" }),
    ]);
    await request();
    await request();
    await request();
    expect(client.identityVersion).toBe(2);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("changes with any new opaque token", async () => {
    const { client, request } = clientMinting(["hqemb_a", "hqemb_b"]);
    await request();
    expect(client.identityVersion).toBe(0);
    await request();
    expect(client.identityVersion).toBe(1);
  });
});
