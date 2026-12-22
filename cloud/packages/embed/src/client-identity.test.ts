import { describe, expect, it, vi } from "vitest";
import { EmbedClient } from "./client";
import type { EmbedToken } from "./token";

/** A client whose every request mints a new token: each one is already due for refresh. */
function clientMinting(tokens: EmbedToken[]) {
  const due = () => new Date(Date.now()).toISOString();
  const queue = tokens.map((token) =>
    typeof token === "string" ? { token, expiresAt: due() } : { expiresAt: due(), ...token },
  );
  const client = new EmbedClient({
    baseUrl: "https://acme.example",
    getToken: async () => queue.shift()!,
    fetch: async () => new Response("{}", { status: 200 }),
  });
  const changed = vi.fn();
  client.onIdentityChange(changed);
  const request = () => client.request("/embed/usage");
  return { client, changed, request };
}

describe("the person a client's token is for", () => {
  it("stays the same across refreshes for the same subject", async () => {
    const { client, changed, request } = clientMinting([
      { token: "a1", subject: "user-1" },
      { token: "a2", subject: "user-1" },
    ]);
    await request();
    await request();
    expect(client.identityVersion).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("changes with the subject", async () => {
    const { client, changed, request } = clientMinting([
      { token: "a1", subject: "user-1" },
      { token: "b1", subject: "user-2" },
    ]);
    await request();
    await request();
    expect(client.identityVersion).toBe(1);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("changes with any new token value when the host names no subject", async () => {
    const { client, changed, request } = clientMinting(["a1", "a2"]);
    await request();
    expect(client.identityVersion).toBe(0);
    await request();
    expect(client.identityVersion).toBe(1);
    expect(changed).toHaveBeenCalledOnce();
  });
});
