import { describe, expect, it, vi } from "vitest";
import { PublicFetchError } from "@/lib/http/public-https-get";
import { exchangeUpstreamCode, refreshUpstream } from "./upstream";

const client = {
  tokenEndpoint: "https://acme.eu.auth0.com/oauth/token",
  clientId: "cloud client",
  clientSecret: "s3cr:t",
  tokenEndpointAuthMethod: "client_secret_basic" as const,
};

describe("the customer provider's token endpoint", () => {
  it("exchanges a code with Basic auth and PKCE, through the public-address guard", async () => {
    const send = vi.fn(async () => ({
      status: 200,
      body: JSON.stringify({ id_token: "eyJ.a.b", refresh_token: "rt-1", access_token: "x" }),
    }));
    expect(
      await exchangeUpstreamCode(
        client,
        {
          code: "c-1",
          redirectUri: "https://acme.hypequery.app/oauth/callback",
          codeVerifier: "v",
        },
        send,
      ),
    ).toEqual({ ok: true, idToken: "eyJ.a.b", refreshToken: "rt-1" });
    const [url, options] = send.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string; method: string },
    ];
    expect(url).toBe(client.tokenEndpoint);
    expect(options.method).toBe("POST");
    expect(options.headers.Authorization).toBe(
      `Basic ${Buffer.from("cloud+client:s3cr%3At").toString("base64")}`,
    );
    const form = new URLSearchParams(options.body);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "authorization_code",
      code: "c-1",
      redirect_uri: "https://acme.hypequery.app/oauth/callback",
      code_verifier: "v",
    });
  });

  it("sends the secret in the form for client_secret_post", async () => {
    const send = vi.fn(async () => ({ status: 200, body: "{}" }));
    await refreshUpstream({ ...client, tokenEndpointAuthMethod: "client_secret_post" }, "rt", send);
    const [, options] = send.mock.calls[0] as unknown as [
      string,
      { body: string; headers: object },
    ];
    expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "rt",
      client_id: "cloud client",
      client_secret: "s3cr:t",
    });
    expect(options.headers).not.toHaveProperty("Authorization");
  });

  it.each([
    ["the user's refresh token", 400, '{"error":"invalid_grant"}', "rejected"],
    ["the user, with a 401", 401, '{"error":"invalid_grant"}', "rejected"],
    ["the user, in no OAuth form", 403, "Forbidden", "rejected"],
    ["our client secret", 401, '{"error":"invalid_client"}', "unavailable"],
    ["our client secret, with a 400", 400, '{"error":"invalid_client"}', "unavailable"],
    ["our client's grant types", 400, '{"error":"unauthorized_client"}', "unavailable"],
    ["a moved endpoint", 404, "Not found", "unavailable"],
    ["a redirect", 302, "", "unavailable"],
  ])("reads a refusal of %s", async (_, status, body, reason) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await refreshUpstream(client, "rt", async () => ({ status, body }))).toEqual({
      ok: false,
      reason,
    });
    // Ours to fix, so it's logged, without the secret or the token.
    expect(logged).toHaveBeenCalledTimes(reason === "unavailable" ? 1 : 0);
    logged.mockRestore();
  });

  it("tells a refusal from an outage", async () => {
    const answer = (status: number) => vi.fn(async () => ({ status, body: '{"error":"x"}' }));
    expect(await refreshUpstream(client, "rt", answer(400))).toEqual({
      ok: false,
      reason: "rejected",
    });
    expect(await refreshUpstream(client, "rt", answer(503))).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const unreachable = vi.fn(async () => {
      throw new PublicFetchError("The host must resolve only to public addresses.");
    });
    expect(await refreshUpstream(client, "rt", unreachable)).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});
