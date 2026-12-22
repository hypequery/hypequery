import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  target: vi.fn(),
  execute: vi.fn(),
  mcp: vi.fn(),
  embedTokens: vi.fn(),
  embedTenants: vi.fn(),
  embedAnalyses: vi.fn(),
  embedThreads: vi.fn(),
  embedQuery: vi.fn(),
  embedTile: vi.fn(),
  embedCatalog: vi.fn(),
  embedUsage: vi.fn(),
  allowedOrigins: vi.fn(),
  signIn: vi.fn(),
  tenantOAuth: vi.fn(),
  jwks: vi.fn(),
  readSnapshot: vi.fn(),
}));

vi.mock("@/lib/signing-keys/jwks", () => ({ handleSigningKeysJwksRequest: mocks.jwks }));
vi.mock("@/lib/embed-chat/query-handler", () => ({ handleEmbedQueryRequest: mocks.embedQuery }));
vi.mock("@/lib/embed-chat/tile-handler", () => ({ handleEmbedTileRequest: mocks.embedTile }));
vi.mock("@/lib/embed-chat/catalog-handler", () => ({
  handleEmbedCatalogRequest: mocks.embedCatalog,
}));
vi.mock("@/lib/embed-chat/usage-handler", () => ({ handleEmbedUsageRequest: mocks.embedUsage }));

vi.mock("@/lib/tenant-mcp/oidc-client-store", () => ({ readTenantSignIn: mocks.signIn }));
vi.mock("@/lib/tenant-mcp/routes", () => ({ handleTenantOAuthRequest: mocks.tenantOAuth }));

vi.mock("@/lib/embed-settings/allowed-origins", () => ({
  allowedOrigins: { get: mocks.allowedOrigins },
}));
vi.mock("@/lib/embed-chat/handler", () => ({ handleThreadsRequest: mocks.embedThreads }));

vi.mock("@/lib/endpoints/customer-target", () => ({
  targetForEndpointSlug: mocks.target,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.readSnapshot,
}));
vi.mock("@/lib/gateway/execute-handler", () => ({ handleExecuteRequest: mocks.execute }));
vi.mock("@/lib/mcp/route-handler", () => ({ handleMcpPost: mocks.mcp }));
vi.mock("@/lib/embed-tokens/mint-handler", () => ({
  handleEmbedTokenRequest: mocks.embedTokens,
}));
vi.mock("@/lib/customer-access/tenant-sync-handler", () => ({
  handleEmbedTenantSyncRequest: mocks.embedTenants,
}));
vi.mock("@/lib/analyses/handler", () => ({ handleAnalysesRequest: mocks.embedAnalyses }));

import { dispatchCustomerGatewayRequest } from "./router";

const GET = dispatchCustomerGatewayRequest;
const POST = dispatchCustomerGatewayRequest;
const OPTIONS = dispatchCustomerGatewayRequest;

const target = { project: "acme:analytics", environment: "production" };
/** What the gateway handlers receive: the live target for the project alone. */
const live = { project: "acme:analytics", environment: "production" };
const snapshot = { target: live, readSnapshot: mocks.readSnapshot };
const host = "orders-123.hypequery.app";
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });
const request = (path: string, hostname = host) =>
  new Request(`https://app.hypequery.com/api/customer-gateway${path}`, {
    method: "POST",
    headers: {
      host: hostname,
      cookie: "hypequery.session_token=forged",
      authorization: "Bearer hqgw_token",
    },
    body: "{}",
  });

describe("customer hostname dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.target.mockResolvedValue(target);
    mocks.execute.mockResolvedValue(new Response("rest"));
    mocks.mcp.mockResolvedValue(new Response("mcp"));
    mocks.embedTokens.mockResolvedValue(new Response("embed"));
    mocks.embedTenants.mockResolvedValue(new Response("tenants"));
    mocks.embedAnalyses.mockImplementation(async () => new Response("analyses"));
    mocks.embedThreads.mockResolvedValue(new Response("threads"));
    mocks.embedQuery.mockResolvedValue(new Response("query"));
    mocks.embedTile.mockImplementation(async () => new Response("tile"));
    mocks.embedCatalog.mockResolvedValue(new Response("catalog"));
    mocks.embedUsage.mockResolvedValue(new Response("usage"));
    mocks.allowedOrigins.mockResolvedValue(["https://app.acme.com"]);
    mocks.signIn.mockResolvedValue(null);
    mocks.tenantOAuth.mockImplementation(async () => new Response("tenant-oauth"));
    mocks.jwks.mockImplementation(async () => Response.json({ keys: [] }));
  });

  it("serves the project's signing-key JWKS for the persisted target, never a dataset", async () => {
    const response = await GET(
      new Request("https://app.hypequery.com/api/customer-gateway/.well-known/jwks.json", {
        headers: { host },
      }),
      context([".well-known", "jwks.json"]),
    );
    expect(await response.json()).toEqual({ keys: [] });
    expect(mocks.jwks).toHaveBeenCalledWith(expect.any(Request), target);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("serves the <script> embed on the customer origin, never as a dataset", async () => {
    const response = await GET(
      new Request("https://app.hypequery.com/api/customer-gateway/sdk/v2/embed.js", {
        headers: { host },
      }),
      context(["sdk", "v2", "embed.js"]),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await response.text()).toContain("mountEmbed");
    expect(mocks.execute).not.toHaveBeenCalled();
    // An unallocated customer host serves nothing.
    mocks.target.mockResolvedValueOnce(null);
    const unknown = await GET(
      new Request("https://app.hypequery.com/api/customer-gateway/sdk/v2/embed.js", {
        headers: { host: "nobody-1.hypequery.app" },
      }),
      context(["sdk", "v2", "embed.js"]),
    );
    expect(unknown.status).toBe(404);
  });

  describe("browsers on the customer's pages", () => {
    const browser = (method: string, path: string, origin: string) =>
      new Request(`https://app.hypequery.com/api/customer-gateway${path}`, {
        method,
        headers: { host, origin, authorization: "Bearer hqemb_v1_token" },
      });

    it("lets listed origins call threads and dashboards", async () => {
      for (const [path, parts, body] of [
        ["/embed/threads", ["embed", "threads"], "threads"],
        ["/embed/dashboards/abc", ["embed", "dashboards", "abc"], "analyses"],
        ["/embed/catalog", ["embed", "catalog"], "catalog"],
        ["/embed/usage", ["embed", "usage"], "usage"],
      ] as const) {
        const response = await GET(
          browser("GET", path, "https://app.acme.com"),
          context([...parts]),
        );
        expect(await response.text()).toBe(body);
        expect(response.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
      }
      expect(mocks.allowedOrigins).toHaveBeenCalledWith("orders-123");
    });

    it("does not route the removed analyses alias", async () => {
      const response = await GET(
        browser("GET", "/embed/analyses/abc", "https://app.acme.com"),
        context(["embed", "analyses", "abc"]),
      );
      expect(response.status).toBe(404);
      expect(mocks.embedAnalyses).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("answers preflights and refuses unlisted origins before running anything", async () => {
      const preflight = await OPTIONS(
        browser("OPTIONS", "/embed/threads", "https://app.acme.com"),
        context(["embed", "threads"]),
      );
      expect(preflight.status).toBe(204);
      const refused = await POST(
        browser("POST", "/embed/threads", "https://evil.example"),
        context(["embed", "threads"]),
      );
      expect(refused.status).toBe(403);
      expect(mocks.embedThreads).not.toHaveBeenCalled();
    });

    it("applies the same policy to answer-card queries", async () => {
      const allowed = await POST(
        browser("POST", "/embed/query", "https://app.acme.com"),
        context(["embed", "query"]),
      );
      expect(await allowed.text()).toBe("query");
      expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
      const refused = await POST(
        browser("POST", "/embed/query", "https://evil.example"),
        context(["embed", "query"]),
      );
      expect(refused.status).toBe(403);
      expect(mocks.embedQuery).toHaveBeenCalledTimes(1);
    });

    it("applies the same policy to server-run dashboard tiles, saved and draft", async () => {
      const saved = ["embed", "dashboards", "a-1", "tiles", "t-1", "query"];
      for (const [parts, route] of [
        [["embed", "tiles", "query"], { kind: "draft" }],
        [saved, { kind: "saved", dashboardId: "a-1", tileId: "t-1" }],
      ] as const) {
        const path = `/${parts.join("/")}`;
        const allowed = await POST(
          browser("POST", path, "https://app.acme.com"),
          context([...parts]),
        );
        expect(await allowed.text()).toBe("tile");
        expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
        expect(mocks.embedTile).toHaveBeenLastCalledWith(expect.any(Request), live, route);
        const refused = await POST(
          browser("POST", path, "https://evil.example"),
          context([...parts]),
        );
        expect(refused.status).toBe(403);
      }
      expect(mocks.embedTile).toHaveBeenCalledTimes(2);
      // A saved tile's run never reaches the analyses handler's writes.
      expect(mocks.embedAnalyses).not.toHaveBeenCalled();
      expect(
        (
          await GET(
            browser("GET", "/embed/tiles/query", "https://app.acme.com"),
            context(["embed", "tiles", "query"]),
          )
        ).status,
      ).toBe(404);
    });

    it("lets end-user tokens query datasets from listed origins", async () => {
      const path = "/api/analytics/datasets/orders/query";
      const parts = ["api", "analytics", "datasets", "orders", "query"];
      for (const token of ["hqemb_v1_token", "eyJhbGciOiJSUzI1NiJ9.e30.sig"]) {
        mocks.execute.mockClear();
        mocks.execute.mockImplementation(async () => new Response("rest"));
        const allowed = await POST(
          new Request(`https://app.hypequery.com/api/customer-gateway${path}`, {
            method: "POST",
            headers: { host, origin: "https://app.acme.com", authorization: `Bearer ${token}` },
            body: "{}",
          }),
          context(parts),
        );
        expect(await allowed.text()).toBe("rest");
        expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
        expect(allowed.headers.get("access-control-expose-headers")).toContain(
          "X-Hypequery-Request-Id",
        );
      }
      const refused = await POST(browser("POST", path, "https://evil.example"), context(parts));
      expect(refused.status).toBe(403);
      expect(mocks.execute).toHaveBeenCalledTimes(1);
    });

    it("answers dataset preflights, including the typed client's schema header", async () => {
      const preflight = await OPTIONS(
        new Request(
          "https://app.hypequery.com/api/customer-gateway/api/analytics/datasets/orders/query",
          {
            method: "OPTIONS",
            headers: {
              host,
              origin: "https://app.acme.com",
              "access-control-request-method": "POST",
              "access-control-request-headers":
                "authorization, content-type, x-hypequery-client-schema",
            },
          },
        ),
        context(["api", "analytics", "datasets", "orders", "query"]),
      );
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-headers")).toBe(
        "authorization, content-type, x-hypequery-client-schema",
      );
      expect(preflight.headers.get("access-control-allow-methods")).toContain("PATCH");
      expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("lets a malformed token through to authentication, with a readable refusal", async () => {
      mocks.execute.mockClear();
      mocks.execute.mockImplementation(async () => new Response("unauthorized", { status: 401 }));
      const response = await POST(
        new Request(
          "https://app.hypequery.com/api/customer-gateway/api/analytics/datasets/orders/query",
          {
            method: "POST",
            headers: { host, origin: "https://app.acme.com", authorization: "Bearer eyJnot-a-jwt" },
            body: "{}",
          },
        ),
        context(["api", "analytics", "datasets", "orders", "query"]),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("access-control-allow-origin")).toBe("https://app.acme.com");
      expect(mocks.execute).toHaveBeenCalledTimes(1);
    });

    it("never gives gateway keys CORS, even from a page", async () => {
      const response = await POST(
        new Request(
          "https://app.hypequery.com/api/customer-gateway/api/analytics/datasets/orders/query",
          {
            method: "POST",
            headers: { host, origin: "https://app.acme.com", authorization: "Bearer hqgw_v1_key" },
            body: "{}",
          },
        ),
        context(["api", "analytics", "datasets", "orders", "query"]),
      );
      expect(await response.text()).toBe("rest");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(mocks.allowedOrigins).not.toHaveBeenCalled();
    });

    it("leaves server-to-server paths alone", async () => {
      await POST(request("/embed/tokens"), context(["embed", "tokens"]));
      expect(mocks.allowedOrigins).not.toHaveBeenCalled();
    });
  });

  it("sends dashboards to the persistence handler", async () => {
    const response = await POST(
      request("/embed/dashboards/abc/versions"),
      context(["embed", "dashboards", "abc", "versions"]),
    );
    expect(await response.text()).toBe("analyses");
    expect(mocks.embedAnalyses.mock.calls.map((call) => call.slice(1))).toEqual([
      [live, ["abc", "versions"]],
    ]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("sends /embed/tenants to tenant sync for the persisted target", async () => {
    const response = await POST(request("/embed/tenants"), context(["embed", "tenants"]));
    expect(await response.text()).toBe("tenants");
    expect(mocks.embedTenants.mock.calls[0]![1]).toEqual(live);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("sends /embed/tokens to minting for the persisted target, never to a dataset", async () => {
    const response = await POST(request("/embed/tokens"), context(["embed", "tokens"]));
    expect(await response.text()).toBe("embed");
    const [forwarded, requestedTarget] = mocks.embedTokens.mock.calls[0]!;
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(requestedTarget).toEqual(live);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("uses the persisted target and forwards the public REST path without app cookies", async () => {
    const response = await POST(
      request("/api/analytics/datasets/orders/query"),
      context(["api", "analytics", "datasets", "orders", "query"]),
    );
    expect(await response.text()).toBe("rest");
    expect(mocks.target).toHaveBeenCalledWith("orders-123");
    const [forwarded, path, executeContext] = mocks.execute.mock.calls[0]!;
    expect(new URL(forwarded.url).origin).toBe(`https://${host}`);
    expect(new URL(forwarded.url).pathname).toBe("/api/analytics/datasets/orders/query");
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(path).toEqual(["api", "analytics", "datasets", "orders", "query"]);
    expect(executeContext).toEqual(snapshot);
  });

  it.each([{ path: undefined }, { path: [] }])(
    "forwards the root path to dataset dispatch (path: $path)",
    async ({ path }) => {
      const response = await POST(request("/?limit=10"), {
        params: Promise.resolve({ path }),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("rest");
      const [forwarded, forwardedPath, executeContext] = mocks.execute.mock.calls[0]!;
      expect(forwarded.url).toBe(`https://${host}/?limit=10`);
      expect(forwarded.headers.get("cookie")).toBeNull();
      expect(forwarded.headers.get("authorization")).toBe("Bearer hqgw_token");
      expect(await forwarded.text()).toBe("{}");
      expect(forwardedPath).toEqual([]);
      expect(executeContext).toEqual(snapshot);
      expect(mocks.mcp).not.toHaveBeenCalled();
    },
  );

  it("routes MCP and publishes metadata for the same resource", async () => {
    const response = await POST(request("/mcp"), context(["mcp"]));
    expect(await response.text()).toBe("mcp");
    const [forwarded] = mocks.mcp.mock.calls[0]!;
    expect(forwarded.url).toBe(`https://${host}/mcp`);

    vi.stubEnv("BETTER_AUTH_URL", "https://app.hypequery.com");
    const metadata = await GET(
      new Request(
        "https://app.hypequery.com/api/customer-gateway/.well-known/oauth-protected-resource/mcp",
        {
          headers: { host },
        },
      ),
      context([".well-known", "oauth-protected-resource", "mcp"]),
    );
    expect(await metadata.json()).toMatchObject({
      resource: `https://${host}/mcp`,
      authorization_servers: ["https://app.hypequery.com/api/auth"],
    });
    vi.unstubAllEnvs();
  });

  it("points MCP clients at the tenant sign-in server once OIDC sign-in is set up", async () => {
    mocks.signIn.mockResolvedValue({ projectId: "env-1" });
    const metadata = await GET(
      new Request(
        "https://app.hypequery.com/api/customer-gateway/.well-known/oauth-protected-resource/mcp",
        { headers: { host } },
      ),
      context([".well-known", "oauth-protected-resource", "mcp"]),
    );
    expect(await metadata.json()).toMatchObject({
      resource: `https://${host}/mcp`,
      authorization_servers: [`https://${host}`],
    });
    expect(mocks.signIn).toHaveBeenCalledWith(target);
  });

  it("hands OAuth paths to the tenant server with its own cookie, never to datasets", async () => {
    for (const parts of [
      [".well-known", "oauth-authorization-server"],
      ["oauth", "authorize"],
      ["oauth", "token"],
      ["oauth", "unknown"],
    ]) {
      mocks.tenantOAuth.mockClear();
      const sent = new Request(
        `https://app.hypequery.com/api/customer-gateway/${parts.join("/")}`,
        {
          method: "POST",
          headers: { host, cookie: "__Host-hqmcb_x=y" },
          body: "{}",
        },
      );
      expect(await (await POST(sent, context(parts))).text()).toBe("tenant-oauth");
      const [forwarded, input] = mocks.tenantOAuth.mock.calls[0]!;
      expect(forwarded).toBe(sent);
      expect(input).toEqual({ pathname: `/${parts.join("/")}`, origin: `https://${host}`, target });
    }
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("does not accept a direct app-host call or an unallocated customer host", async () => {
    expect((await POST(request("/mcp", "app.hypequery.com"), context(["mcp"]))).status).toBe(404);
    expect(mocks.target).not.toHaveBeenCalled();
    mocks.target.mockResolvedValueOnce(null);
    expect((await POST(request("/mcp"), context(["mcp"]))).status).toBe(404);
    expect(mocks.mcp).not.toHaveBeenCalled();
  });
});
