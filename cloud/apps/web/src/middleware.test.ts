import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/embed-settings/allowed-origins", () => ({ allowedOrigins: { get: mocks.get } }));

import { config, middleware } from "./middleware";

const nonceOf = (policy: string | null) => /'nonce-([^']+)'/.exec(policy ?? "")?.[1];

const call = (path: string, host = "cloud.hypequery.com") =>
  middleware(new NextRequest(`https://${host}${path}`, { headers: { host } }));

describe("middleware: the hosted embed's frame policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockResolvedValue(["https://app.acme.com"]);
  });

  it("lets the endpoint's allowed origins frame its embed", async () => {
    const response = await call("/embed/orders-123/chat");
    expect(mocks.get).toHaveBeenCalledWith("orders-123");
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors https://app.acme.com;",
    );
  });

  it("denies framing for an invalid slug without a lookup, and when the lookup fails", async () => {
    expect((await call("/embed/Bad_Slug")).headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(mocks.get).not.toHaveBeenCalled();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.get.mockRejectedValueOnce(new Error("db down"));
    const response = await call("/embed/orders-123");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    error.mockRestore();
  });

  it("enforces the embed's policy with a nonce, whatever CSP_ENFORCE says", async () => {
    const response = await call("/embed/orders-123/chat");
    const policy = response.headers.get("content-security-policy");
    expect(response.headers.get("content-security-policy-report-only")).toBeNull();
    const nonce = nonceOf(policy);
    expect(nonce).toBeTruthy();
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
  });

  it("leaves other paths and customer hosts to their own handling", async () => {
    expect(
      (await call("/embed/threads", "orders-123.hypequery.app")).headers.get(
        "content-security-policy",
      ),
    ).toBeNull();
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("gives a self-hosted instance's customer host the customer headers", async () => {
    vi.stubEnv("HYPEQUERY_CUSTOMER_DOMAIN", "customers.example.net");
    try {
      const response = await call("/v1/datasets", "orders-123.customers.example.net");
      expect(response.headers.get("x-middleware-rewrite")).toContain(
        "/api/customer-gateway/v1/datasets",
      );
      const policy =
        response.headers.get("content-security-policy") ??
        response.headers.get("content-security-policy-report-only");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toContain("report-uri");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      // Nothing but projects is served under the domain.
      expect((await call("/", "customers.example.net")).status).toBe(404);
      expect((await call("/", "a.b.customers.example.net")).status).toBe(404);
      // And hypequery.app is no longer this instance's.
      expect(
        (await call("/chat", "orders-123.hypequery.app")).headers.get("x-middleware-rewrite"),
      ).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leaves the CSP to a customer host's sign-in pages, whose form ends at another origin", async () => {
    vi.stubEnv("HYPEQUERY_CUSTOMER_DOMAIN", "customers.example.net");
    try {
      const csp = async (path: string) => {
        const { headers } = await call(path, "orders-123.customers.example.net");
        expect(headers.get("x-content-type-options"), path).toBe("nosniff");
        expect(headers.get("x-frame-options"), path).toBe("DENY");
        return (
          headers.get("content-security-policy") ??
          headers.get("content-security-policy-report-only")
        );
      };
      for (const path of [
        "/oauth/authorize?client_id=x",
        "/oauth/authorize/confirm",
        "/oauth/authorize/app",
        "/oauth/callback",
      ])
        expect(await csp(path), path).toBeNull();
      for (const path of ["/oauth/token", "/oauth/authorized", "/mcp", "/v1/oauth/authorize"])
        expect(await csp(path), path).toContain("form-action 'self'");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets the embed call a localhost customer domain", async () => {
    vi.stubEnv("HYPEQUERY_CUSTOMER_DOMAIN", "customers.localhost:3000");
    try {
      const response = await call("/embed/orders-123/chat", "localhost:3000");
      expect(response.headers.get("content-security-policy")).toMatch(
        /connect-src [^;]*http:\/\/orders-123\.customers\.localhost:3000;/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("skips static assets", () => {
    const matcher = new RegExp(`^${config.matcher}$`);
    expect(matcher.test("/_next/static/chunks/app.js")).toBe(false);
    expect(matcher.test("/embed/orders-123")).toBe(true);
  });
});

describe("middleware: the app's nonce CSP", () => {
  it("sends one report-only policy with a fresh nonce, and passes the nonce to the page", async () => {
    const first = await call("/chat", "cloud.hypequery.com");
    const second = await call("/login");
    const policy = second.headers.get("content-security-policy-report-only");
    expect(second.headers.get("content-security-policy")).toBeNull();
    const nonce = nonceOf(policy);
    expect(nonce).toBeTruthy();
    expect(policy).toContain("'strict-dynamic'");
    expect(policy).toContain("frame-ancestors 'none'");
    // Next.js reads the nonce from the request's CSP; the root layout from x-nonce.
    expect(second.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(second.headers.get("x-middleware-request-content-security-policy-report-only")).toBe(
      policy,
    );
    // A redirect still carries a policy, and every response gets its own nonce.
    expect(first.status).toBe(307);
    expect(nonceOf(first.headers.get("content-security-policy-report-only"))).not.toBe(nonce);
  });

  it("drops a CSP or nonce the client sent, so only middleware's nonce reaches the page", async () => {
    const host = "cloud.hypequery.com";
    const response = await middleware(
      new NextRequest(`https://${host}/login`, {
        headers: {
          host,
          "content-security-policy": "script-src 'nonce-attackerattacker00'",
          "x-nonce": "attackerattacker00",
        },
      }),
    );
    const nonce = nonceOf(response.headers.get("content-security-policy-report-only"));
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBeNull();
    // Headers missing from the override list are removed from the request.
    const kept = response.headers.get("x-middleware-override-headers")!.split(",");
    expect(kept).not.toContain("content-security-policy");
    expect(kept).toContain("content-security-policy-report-only");
  });

  it("enforces it once CSP_ENFORCE is set", async () => {
    vi.stubEnv("CSP_ENFORCE", "true");
    try {
      const response = await call("/login");
      expect(response.headers.get("content-security-policy-report-only")).toBeNull();
      expect(nonceOf(response.headers.get("content-security-policy"))).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("middleware: signed-in pages", () => {
  it.each(["/dashboards", "/dashboards/7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b"])(
    "sends a signed-out visitor from %s to login",
    async (path) => {
      const response = await call(path);
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("callbackUrl")).toBe(path);
    },
  );

  it("keeps the request a Logs link opens through sign-in, and only that", async () => {
    const id = "39e3daa3-e9a7-4b6f-8dba-cfefd302b86d";
    const callback = async (path: string) =>
      new URL((await call(path)).headers.get("location")!).searchParams.get("callbackUrl");
    expect(await callback(`/logs?status=error&request=${id.toUpperCase()}`)).toBe(
      `/logs?request=${id}`,
    );
    expect(await callback("/logs?request=orders")).toBe("/logs");
    expect(await callback(`/datasets?request=${id}`)).toBe("/datasets");
  });
});

describe("middleware: auth routes", () => {
  // The cookie may name a session that no longer exists; the protected page
  // would send the visitor straight back, so redirecting away from login loops.
  it.each(["/login", "/login?callbackUrl=/datasets"])(
    "serves %s even when a session cookie is present",
    async (path) => {
      const host = "localhost:3002";
      const response = await middleware(
        new NextRequest(`http://${host}${path}`, {
          headers: { host, cookie: "better-auth.session_token=stale.signature" },
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    },
  );

  it("still lets a cookie through to protected pages, which check the session", async () => {
    const host = "localhost:3002";
    const response = await middleware(
      new NextRequest(`http://${host}/datasets`, {
        headers: { host, cookie: "better-auth.session_token=stale.signature" },
      }),
    );
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("middleware: the app's own MCP host", () => {
  const appHost = "mcp.hypequery.com";

  it("serves only the connector and its OAuth discovery documents there", async () => {
    vi.stubEnv("HYPEQUERY_APP_MCP_ORIGIN", `https://${appHost}`);
    try {
      for (const path of [
        "/mcp",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
      ]) {
        const response = await call(path, appHost);
        expect(response.status, path).toBe(200);
        expect(response.headers.get("x-middleware-next"), path).toBe("1");
        // A protocol endpoint, not a page: no nonce or CSP.
        expect(response.headers.get("content-security-policy-report-only"), path).toBeNull();
      }
      for (const path of ["/", "/login", "/dashboards", "/api/auth/oauth2/authorize", "/mcp/x"]) {
        const response = await call(path, appHost);
        expect(response.status, path).toBe(404);
        expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
          "Nothing is served here. Connect your MCP client to https://mcp.hypequery.com/mcp.",
        );
      }
      // An explicit default port is still the app host, not a way round to the app's pages.
      expect((await call("/login", `${appHost}:443`)).status).toBe(404);
      expect((await call("/mcp", `${appHost}:443`)).headers.get("x-middleware-next")).toBe("1");
      // The app origin is unchanged.
      expect((await call("/login")).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is an ordinary host while the app origin isn't configured", async () => {
    const response = await call("/login", appHost);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy-report-only")).toBeTruthy();
  });
});

describe("middleware: an MCP client's sign-in", () => {
  const signed =
    "/login?response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Fmeta&state=s1&exp=1900000000&sig=abc";

  it("keeps the signed authorization query for the resume route, httpOnly and short-lived", async () => {
    const response = await call(signed);
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(
      `hq_oauth_resume=${encodeURIComponent(signed.slice("/login?".length))}`,
    );
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Max-Age=600/i);
    expect(response.headers.get("content-security-policy-report-only")).toBeTruthy();
  });

  it("keeps nothing too large to survive as a cookie once encoded", async () => {
    const response = await call(`${signed}&state_extra=${"%26".repeat(1_200)}`);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("keeps nothing for an ordinary sign-in", async () => {
    expect((await call("/login?callbackUrl=/datasets")).headers.get("set-cookie")).toBeNull();
    expect(
      (await call("/signup" + signed.slice("/login".length))).headers.get("set-cookie"),
    ).toBeNull();
  });
});
