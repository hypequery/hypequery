import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import { toConnectChoice } from "./connect-choice";
import { isRegisteredRedirectUri, readAppOAuthRequest, startAppCustomerSignIn } from "./sign-in";
import { authenticateAppClient, isCustomerRevocation, isCustomerTokenRequest } from "./token";

const ISSUER = "http://localhost:3000";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const challenge = createHash("sha256").update("v".repeat(43)).digest("base64url");

function query(overrides: Record<string, string | null> = {}) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: "claude",
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ISSUER}/mcp`,
    scope: "data:read",
    state: "s1",
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  return params.toString();
}

const client = {
  name: "Claude",
  disabled: false,
  redirectUris: [REDIRECT],
  grantTypes: ["authorization_code", "refresh_token"],
  responseTypes: ["code"],
};

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", ISSUER);
});

describe("authorize branching for the app's /mcp", () => {
  const login = (location: string) => new Response(null, { status: 302, headers: { location } });

  it("sends a signed-out visitor to the team-or-customer choice, keeping the query", () => {
    const routed = toConnectChoice(login(`/login?${query()}&sig=abc`), `${ISSUER}/mcp`);
    expect(routed.status).toBe(302);
    expect(routed.headers.get("location")).toBe(`/oauth/connect?${query()}&sig=abc`);
  });

  it("leaves per-project resources, consent redirects and foreign locations alone", () => {
    const perProject = toConnectChoice(
      login("/login?x=1"),
      `${ISSUER}/api/gateway/acme:analytics/mcp`,
    );
    expect(perProject.headers.get("location")).toBe("/login?x=1");
    const consent = toConnectChoice(login("/oauth/authorize?x=1"), `${ISSUER}/mcp`);
    expect(consent.headers.get("location")).toBe("/oauth/authorize?x=1");
    const foreign = toConnectChoice(login("https://evil.example/login?x=1"), `${ISSUER}/mcp`);
    expect(foreign.headers.get("location")).toBe("https://evil.example/login?x=1");
  });
});

describe("the OAuth request a customer completes", () => {
  const findClient = async () => client;

  it("accepts a registered client's request for the app's /mcp", async () => {
    expect(await readAppOAuthRequest(query(), { findClient })).toEqual({
      clientId: "claude",
      clientName: "Claude",
      redirectUri: REDIRECT,
      clientState: "s1",
      codeChallenge: challenge,
    });
  });

  it("refuses anything Better Auth would: redirect, PKCE, resource, client", async () => {
    const refusals: Record<string, string | null>[] = [
      { redirect_uri: "https://evil.example/callback" },
      { code_challenge_method: "plain" },
      { code_challenge: null },
      { resource: `${ISSUER}/api/gateway/acme:analytics/mcp` },
      { response_type: "token" },
      { state: "x".repeat(1_025) },
    ];
    for (const overrides of refusals) {
      expect(await readAppOAuthRequest(query(overrides), { findClient })).toBeNull();
    }
    expect(await readAppOAuthRequest(query(), { findClient: async () => null })).toBeNull();
    expect(
      await readAppOAuthRequest(query(), {
        findClient: async () => ({ ...client, disabled: true }),
      }),
    ).toBeNull();
  });

  it("lets a native client's http loopback redirect use any port, as Better Auth does", async () => {
    const native = async () => ({
      ...client,
      redirectUris: ["http://127.0.0.1/callback", "http://localhost:8123/cb"],
    });
    for (const redirect of [
      "http://127.0.0.1:53123/callback",
      "http://127.0.0.1/callback",
      "http://localhost:49152/cb",
    ]) {
      const read = await readAppOAuthRequest(query({ redirect_uri: redirect }), {
        findClient: native,
      });
      // The sign-in returns to the port the client is listening on.
      expect(read?.redirectUri, redirect).toBe(redirect);
    }
    // Only the port may differ: not the host, path, scheme, query or userinfo.
    for (const redirect of [
      "http://127.0.0.2:53123/callback",
      "http://localhost:53123/callback",
      "http://127.0.0.1:53123/other",
      "http://127.0.0.1:53123/callback?x=1",
      "http://user@127.0.0.1:53123/callback",
      "http://127.0.0.1:53123/callback#f",
      "https://127.0.0.1:53123/callback",
    ]) {
      expect(
        await readAppOAuthRequest(query({ redirect_uri: redirect }), { findClient: native }),
        redirect,
      ).toBeNull();
    }
  });

  it("keeps non-loopback hosts and https loopback exact, port included", () => {
    // A host that isn't loopback never gets the port allowance.
    expect(
      isRegisteredRedirectUri(
        ["http://client.example/callback"],
        "http://client.example:8080/callback",
      ),
    ).toBe(false);
    expect(
      isRegisteredRedirectUri(
        ["https://client.example/callback"],
        "https://client.example:8443/callback",
      ),
    ).toBe(false);
    expect(
      isRegisteredRedirectUri(
        ["http://127.0.0.1.evil.example/cb"],
        "http://127.0.0.1.evil.example:81/cb",
      ),
    ).toBe(false);
    // https on loopback is exact.
    expect(isRegisteredRedirectUri(["https://localhost/cb"], "https://localhost:8443/cb")).toBe(
      false,
    );
    expect(
      isRegisteredRedirectUri(["https://localhost:8443/cb"], "https://localhost:8443/cb"),
    ).toBe(true);
    // IPv6 loopback varies by port like the others.
    expect(isRegisteredRedirectUri(["http://[::1]/cb"], "http://[::1]:5000/cb")).toBe(true);
    expect(isRegisteredRedirectUri([], "http://127.0.0.1:1/cb")).toBe(false);
  });

  it("hands a listed company's sign-in to its customer origin with a one-time token", async () => {
    const createAuthorization = vi.fn(async () => ({
      requestId: "11111111-1111-4111-8111-111111111111",
      handoffToken: "hqmcb_token",
    }));
    const started = await startAppCustomerSignIn(
      { oauthQuery: query(), company: "listing" },
      {
        readRequest: (raw) => readAppOAuthRequest(raw, { findClient }),
        resolveCompany: async () => ({
          projectId: "p1",
          protocolName: "acme:analytics",
          endpointSlug: "acme-analytics",
          displayName: "Acme",
        }),
        readSignIn: async () => ({ projectId: "p1" }) as never,
        createAuthorization,
      },
    );
    expect(started).toEqual({
      ok: true,
      company: "Acme",
      redirectTo:
        "https://acme-analytics.hypequery.app/oauth/authorize/app?request=11111111-1111-4111-8111-111111111111&handoff=hqmcb_token",
    });
    expect(createAuthorization).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ clientId: "claude" }),
    );
  });

  it("starts nothing for an unlisted company or a stale request", async () => {
    const createAuthorization = vi.fn();
    const unlisted = await startAppCustomerSignIn(
      { oauthQuery: query(), company: "listing" },
      {
        readRequest: (raw) => readAppOAuthRequest(raw, { findClient }),
        resolveCompany: async () => null,
        createAuthorization,
      },
    );
    expect(unlisted).toEqual({ ok: false, reason: "unavailable" });
    const stale = await startAppCustomerSignIn(
      { oauthQuery: query(), company: "listing" },
      { readRequest: async () => null, createAuthorization },
    );
    expect(stale).toEqual({ ok: false, reason: "invalid-request" });
    expect(createAuthorization).not.toHaveBeenCalled();
  });
});

describe("the app's token endpoint for customers", () => {
  const code = `hqmcc_${"a".repeat(43)}`;
  const refresh = `hqmcr_${"b".repeat(43)}`;

  it("takes only tenant sign-in secrets; members' requests stay with Better Auth", () => {
    expect(
      isCustomerTokenRequest(new URLSearchParams({ grant_type: "authorization_code", code })),
    ).toBe(true);
    expect(
      isCustomerTokenRequest(
        new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }),
      ),
    ).toBe(true);
    expect(
      isCustomerTokenRequest(
        new URLSearchParams({ grant_type: "authorization_code", code: "abc" }),
      ),
    ).toBe(false);
    expect(
      isCustomerTokenRequest(
        new URLSearchParams({ grant_type: "refresh_token", refresh_token: "hqmcp_rt_x" }),
      ),
    ).toBe(false);
    expect(isCustomerRevocation(new URLSearchParams({ token: refresh }))).toBe(true);
    expect(isCustomerRevocation(new URLSearchParams({ token: "hqmcp_x" }))).toBe(false);
  });

  it("authenticates public clients without a secret and confidential ones through Better Auth", async () => {
    const publicClient = async () => ({ disabled: false, tokenEndpointAuthMethod: "none" });
    expect(
      await authenticateAppClient(
        { clientId: "c", clientSecret: null, method: "none" },
        { findClient: publicClient },
      ),
    ).toBe(true);
    expect(
      await authenticateAppClient(
        { clientId: "c", clientSecret: "s", method: "client_secret_post" },
        { findClient: publicClient },
      ),
    ).toBe(false);
    const confidential = async () => ({
      disabled: false,
      tokenEndpointAuthMethod: "client_secret_post",
    });
    const verifySecret = vi.fn(async () => true);
    expect(
      await authenticateAppClient(
        { clientId: "c", clientSecret: null, method: "none" },
        { findClient: confidential, verifySecret },
      ),
    ).toBe(false);
    expect(
      await authenticateAppClient(
        { clientId: "c", clientSecret: "s", method: "client_secret_post" },
        { findClient: confidential, verifySecret },
      ),
    ).toBe(true);
    expect(
      await authenticateAppClient(
        { clientId: "c", clientSecret: null, method: "none" },
        { findClient: async () => null },
      ),
    ).toBe(false);
  });
});
