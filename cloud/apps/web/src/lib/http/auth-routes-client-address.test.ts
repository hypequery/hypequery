import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every request that reaches Better Auth's rate limiter carries the client
 * address the app trusts, in `CLIENT_ADDRESS_HEADER`: the auth route's own, and
 * the requests the app builds for OAuth metadata and consent. Without it Better
 * Auth keys the request to one bucket shared by every caller, so anyone could
 * spend the limit for everyone (security assessment 2026-12).
 */
const mocks = vi.hoisted(() => ({
  // Each takes the request it is called with, which the tests read back.
  handler: vi.fn(async (...[]: [Request]) => Response.json({ url: "https://example.com/done" })),
  nextGet: vi.fn(async (...[]: [Request]) => new Response("ok")),
  nextPost: vi.fn(async (...[]: [Request]) => new Response("ok")),
}));

vi.mock("@/auth", () => ({
  auth: { handler: mocks.handler, api: { getSession: vi.fn(async () => null) } },
}));
vi.mock("better-auth/next-js", () => ({
  toNextJsHandler: () => ({ GET: mocks.nextGet, POST: mocks.nextPost }),
}));
vi.mock("@/lib/connector/oauth", () => ({
  ensureOAuthResource: vi.fn(async () => true),
  ensureConnectorOAuthResource: vi.fn(async () => undefined),
  approveConnectorGrant: vi.fn(async () => undefined),
}));
vi.mock("@/lib/connector/consent", () => ({
  resolveConnectorConsentContext: vi.fn(async () => ({
    issuer: "https://app.hypequery.com",
    resource: "https://app.hypequery.com/mcp",
    userId: "user-1",
  })),
}));
vi.mock("@/lib/mcp-oauth/consent-context", () => ({
  resolveConsentContext: vi.fn(async () => ({
    issuer: "https://app.hypequery.com",
    resource: "https://acme.hypequery.app/mcp",
    projectId: "project-1",
    userId: "user-1",
  })),
}));
vi.mock("@/lib/mcp-oauth/provider-resource", () => ({
  ensureMcpOAuthResource: vi.fn(async () => true),
}));
vi.mock("@/lib/mcp-oauth/provider-grants", () => ({ approveMcpOAuthGrant: vi.fn() }));
vi.mock("@/lib/embed-access/store", () => ({ enabledEmbedTenantKeys: vi.fn() }));
vi.mock("@/lib/customer-app/connect-choice", () => ({
  toConnectChoice: (response: Response) => response,
}));
vi.mock("@/lib/customer-app/token", () => ({
  handleAppCustomerRevoke: vi.fn(),
  handleAppCustomerToken: vi.fn(),
  isCustomerRevocation: () => false,
  isCustomerTokenRequest: () => false,
  readCustomerTokenForm: vi.fn(async () => null),
}));
vi.mock("@/lib/mcp-oauth/offline-access", () => ({
  releaseRefreshTokensFromExpiredSessions: vi.fn(async () => undefined),
}));
vi.mock("@/lib/mcp-oauth/metadata", () => ({
  OAUTH_CORS_HEADERS: {},
  oauthIssuer: () => "https://app.hypequery.com",
}));

import { CLIENT_ADDRESS_HEADER } from "./client-address";

const fromClient = (url: string, init: RequestInit = {}, client = "203.0.113.7") =>
  new Request(url, {
    ...init,
    headers: {
      "x-forwarded-for": `${client}, 34.120.1.1`,
      [CLIENT_ADDRESS_HEADER]: "192.0.2.55",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
const consentBody = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ oauthQuery: "client_id=c&sig=s", accept: false, ...extra });
const stamped = (spy: { mock: { calls: unknown[][] } }) =>
  (spy.mock.calls.at(-1)![0] as Request).headers.get(CLIENT_ADDRESS_HEADER);

describe("client address on requests to Better Auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("HYPEQUERY_TRUSTED_PROXY_HOPS", "1");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("stamps the auth route's GET and POST, replacing a value the client sent", async () => {
    const { GET, POST } = await import("@/app/api/auth/[...all]/route");
    await GET(fromClient("https://app.hypequery.com/api/auth/get-session"));
    expect(stamped(mocks.nextGet)).toBe("203.0.113.7");
    await POST(
      fromClient("https://app.hypequery.com/api/auth/sign-in/magic-link", {
        method: "POST",
        body: JSON.stringify({ email: "a@example.com" }),
      }),
    );
    expect(stamped(mocks.nextPost)).toBe("203.0.113.7");
  });

  it("stamps the OAuth metadata request the app builds", async () => {
    const { GET } = await import("@/app/.well-known/oauth-authorization-server/route");
    await GET(fromClient("https://app.hypequery.com/.well-known/oauth-authorization-server"));
    expect(stamped(mocks.handler)).toBe("203.0.113.7");
  });

  it("stamps the MCP consent request the app builds", async () => {
    const { POST } = await import("@/app/api/oauth/authorize/route");
    await POST(
      fromClient("https://app.hypequery.com/api/oauth/authorize", {
        method: "POST",
        body: consentBody({ roles: [], scopes: [], tenants: [] }),
      }),
    );
    expect(stamped(mocks.handler)).toBe("203.0.113.7");
  });

  it("stamps the connector consent request the app builds", async () => {
    const { POST } = await import("@/app/api/oauth/connector/route");
    await POST(
      fromClient("https://app.hypequery.com/api/oauth/connector", {
        method: "POST",
        body: consentBody(),
      }),
    );
    expect(stamped(mocks.handler)).toBe("203.0.113.7");
  });

  it("stamps a sentinel when there is no address, never leaving the client's value", async () => {
    const { withClientAddress } = await import("./client-address");
    const request = new Request("https://app.hypequery.com/api/auth/sign-in/magic-link", {
      headers: { [CLIENT_ADDRESS_HEADER]: "192.0.2.55" },
    });
    vi.stubEnv("HYPEQUERY_TRUSTED_PROXY_HOPS", "2");
    expect(withClientAddress(request).headers.get(CLIENT_ADDRESS_HEADER)).toBe("unknown");
  });
});
