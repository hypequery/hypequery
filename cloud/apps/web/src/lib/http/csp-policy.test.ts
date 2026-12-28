import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/embed-settings/allowed-origins", () => ({ allowedOrigins: { get: mocks.get } }));

import { middleware } from "@/middleware";
import {
  analyticsOrigin,
  contentSecurityPolicy,
  securityHeaderRules,
} from "../../../security-headers.mjs";

/**
 * The policy each kind of route gets in a production build, where
 * the app policy is enforced by default. Exact directives, so loosening one
 * (a new origin, a scheme source, 'unsafe-inline' in script-src) fails here.
 */

type Policy = Record<string, string[]>;

function parse(policy: string | null): Policy {
  expect(policy, "a CSP header").toBeTruthy();
  return Object.fromEntries(
    policy!
      .split(";")
      .map((directive) => directive.trim().split(/\s+/))
      .filter((parts) => parts[0])
      .map(([name, ...sources]) => [name!, sources]),
  );
}

const NONCE = /^'nonce-[A-Za-z0-9+/]{16,}={0,2}'$/;

/** Every directive the app sends, except `script-src` and `frame-ancestors`, which vary. */
const SHARED: Policy = {
  "default-src": ["'self'"],
  "base-uri": ["'self'"],
  "object-src": ["'none'"],
  "form-action": ["'self'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:"],
  "font-src": ["'self'", "data:"],
  // Without product analytics, as here, the browser calls only this origin.
  "connect-src": ["'self'"],
  "frame-src": ["'self'"],
  "worker-src": ["'self'"],
};

describe("analyticsOrigin", () => {
  it("reduces the configured host to an https origin, else the default", () => {
    expect(analyticsOrigin("https://eu.i.posthog.com/some/path", "phc_test")).toBe(
      "https://eu.i.posthog.com",
    );
    expect(analyticsOrigin("http://insecure.example.com", "phc_test")).toBe(
      "https://us.i.posthog.com",
    );
    expect(analyticsOrigin("https://user:pw@evil.example.com", "phc_test")).toBe(
      "https://us.i.posthog.com",
    );
    expect(analyticsOrigin("not a url", "phc_test")).toBe("https://us.i.posthog.com");
    expect(analyticsOrigin("", "phc_test")).toBe("https://us.i.posthog.com");
  });

  it("adds PostHog to connect-src only in a build that sends analytics", () => {
    expect(contentSecurityPolicy()).toContain("connect-src 'self';");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_test");
    expect(contentSecurityPolicy()).toContain("connect-src 'self' https://us.i.posthog.com;");
    vi.unstubAllEnvs();
  });
});

function expectStrict(policy: Policy) {
  for (const [name, sources] of Object.entries(policy)) {
    for (const source of sources) {
      // No host wildcards or bare schemes that allow any origin.
      expect(source, `${name} ${source}`).not.toMatch(/^(\*|https?:|wss?:)$/);
      expect(source, `${name} ${source}`).not.toContain("*");
    }
  }
  expect(policy["script-src"]).not.toContain("'unsafe-inline'");
  expect(policy["script-src"]).not.toContain("'unsafe-eval'");
}

const request = (path: string, host = "cloud.hypequery.com", headers: HeadersInit = {}) =>
  middleware(new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } }));

describe("CSP per route type in production", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CSP_ENFORCE", "");
    mocks.get.mockResolvedValue(["https://app.acme.com", "https://*.acme.com"]);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it.each([
    ["app page", "/datasets", { cookie: "better-auth.session_token=t.s" }],
    ["signed-out redirect to login", "/dashboard", {}],
    ["login", "/login", {}],
    ["signup", "/signup", {}],
    ["Google OAuth callback", "/api/auth/callback/google?code=c&state=s", {}],
    ["magic-link verification", "/api/auth/magic-link/verify?token=t", {}],
    ["MCP OAuth consent", "/oauth/authorize?client_id=c&response_type=code", {}],
    ["CLI sign-in", "/cli/authorize", {}],
    ["App API", "/api/gateway/acme/endpoints", {}],
    ["CSP report endpoint", "/api/csp-report", {}],
  ])("%s: enforced app policy, nonce scripts only, never framed", async (_, path, headers) => {
    const response = await request(path, "cloud.hypequery.com", headers);
    expect(response.headers.get("content-security-policy-report-only")).toBeNull();
    const policy = parse(response.headers.get("content-security-policy"));
    const {
      "script-src": script,
      "frame-ancestors": ancestors,
      "report-uri": report,
      ...rest
    } = policy;
    expect(rest).toEqual(SHARED);
    expect(script).toHaveLength(3);
    expect(script![0]).toBe("'self'");
    expect(script![1]).toMatch(NONCE);
    expect(script![2]).toBe("'strict-dynamic'");
    expect(ancestors).toEqual(["'none'"]);
    expect(report).toEqual(["/api/csp-report"]);
    expectStrict(policy);
  });

  it("CSP_ENFORCE=false opts the app back to report-only, with the same policy", async () => {
    vi.stubEnv("CSP_ENFORCE", "false");
    const response = await request("/login");
    expect(response.headers.get("content-security-policy")).toBeNull();
    const policy = parse(response.headers.get("content-security-policy-report-only"));
    expect(policy["connect-src"]).toEqual(["'self'"]);
    expectStrict(policy);
  });

  it("embed frame: always enforced, framable only by the project's allowed origins", async () => {
    vi.stubEnv("CSP_ENFORCE", "false");
    const response = await request("/embed/orders-123/chat");
    expect(response.headers.get("content-security-policy-report-only")).toBeNull();
    const policy = parse(response.headers.get("content-security-policy"));
    const { "script-src": script, "frame-ancestors": ancestors, ...others } = policy;
    const { "report-uri": report, "connect-src": connect, "img-src": images, ...rest } = others;
    const { "connect-src": sharedConnect, "img-src": sharedImages, ...sharedRest } = SHARED;
    expect(rest).toEqual(sharedRest);
    // The SDK in the frame calls its own project's customer domain, and only that.
    expect(connect).toEqual([...sharedConnect!, "https://orders-123.hypequery.app"]);
    // The host's assistant icon may load from the exact origins that frame it, and nowhere else.
    expect(images).toEqual([...sharedImages!, "https://app.acme.com"]);
    expect(report).toEqual(["/api/csp-report"]);
    expect(script![1]).toMatch(NONCE);
    expect(ancestors).toEqual(["https://app.acme.com", "https://*.acme.com"]);
    // The only wildcard anywhere: a subdomain pattern the project configured.
    expectStrict({ ...others, "script-src": script! });
  });

  it("embed frame: allows only its own project's API origin, never another's or the app's pages", async () => {
    const connect = async (path: string) =>
      parse(
        (await request(path)).headers.get("content-security-policy") ??
          (await request(path)).headers.get("content-security-policy-report-only"),
      )["connect-src"];
    expect(await connect("/embed/globex-9")).toContain("https://globex-9.hypequery.app");
    expect(await connect("/embed/globex-9")).not.toContain("https://orders-123.hypequery.app");
    expect((await connect("/login"))!.join(" ")).not.toContain("hypequery.app");
  });

  it("embed frame: HYPEQUERY_EMBED_API_ORIGIN overrides the API origin, reduced to its origin", async () => {
    vi.stubEnv("HYPEQUERY_EMBED_API_ORIGIN", "http://localhost:3000/some/path");
    const policy = parse(
      (await request("/embed/orders-123")).headers.get("content-security-policy"),
    );
    expect(policy["connect-src"]).toContain("http://localhost:3000");
    expect(policy["connect-src"]!.join(" ")).not.toContain("hypequery.app");
  });

  it("refuses connect-src origins that are not one exact https origin", () => {
    for (const origin of [
      "https:",
      "*",
      "https://*.hypequery.app",
      "https://orders.hypequery.app/path",
      "http://orders.hypequery.app",
      "https://orders.hypequery.app; script-src *",
    ]) {
      expect(() => contentSecurityPolicy({ connectOrigins: [origin] }), origin).toThrow(
        "Invalid connect-src origin",
      );
    }
    expect(contentSecurityPolicy({ connectOrigins: ["https://orders.hypequery.app"] })).toContain(
      "https://orders.hypequery.app",
    );
  });

  it("embed frame: the assistant icon may load from the allowed origins, and no other host", async () => {
    mocks.get.mockResolvedValue(["https://app.acme.com", "https://*.acme.dev"]);
    const policy = parse(
      (await request("/embed/orders-123")).headers.get("content-security-policy"),
    );
    // A wildcard allowed origin frames the embed but serves it no images.
    expect(policy["img-src"]).toEqual(["'self'", "data:", "blob:", "https://app.acme.com"]);
    mocks.get.mockResolvedValue([]);
    const unframed = parse(
      (await request("/embed/orders-123")).headers.get("content-security-policy"),
    );
    expect(unframed["img-src"]).toEqual(["'self'", "data:", "blob:"]);
    expect(
      parse((await request("/login")).headers.get("content-security-policy"))["img-src"],
    ).toEqual(["'self'", "data:", "blob:"]);
  });

  it("refuses img-src sources that are keywords, schemes or more than an origin", () => {
    for (const origin of [
      "'unsafe-inline'",
      "'self'",
      "https:",
      "*",
      "https://*.acme.com",
      "https://app.acme.com/logo.png",
      "https://app.acme.com; script-src *",
    ]) {
      expect(() => contentSecurityPolicy({ imageOrigins: [origin] }), origin).toThrow(
        "Invalid img-src origin",
      );
    }
  });

  it("embed frame with no allowed origins: not framable at all", async () => {
    mocks.get.mockResolvedValue([]);
    const policy = parse(
      (await request("/embed/orders-123")).headers.get("content-security-policy"),
    );
    expect(policy["frame-ancestors"]).toEqual(["'none'"]);
  });

  it("customer origin (*.hypequery.app): enforced, no inline script, no report endpoint", async () => {
    // Middleware leaves customer hosts to next.config's static rule.
    const response = await request("/orders", "acme.hypequery.app");
    expect(response.headers.get("content-security-policy")).toBeNull();
    // Two rules match one: the static headers, and a CSP the sign-in pages are left out of.
    const headers = Object.fromEntries(
      securityHeaderRules(true)
        .filter((rule) => rule.has)
        .flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
    );
    expect(headers["Content-Security-Policy-Report-Only"]).toBeUndefined();
    const policy = parse(headers["Content-Security-Policy"]!);
    const { "script-src": script, "frame-ancestors": ancestors, ...rest } = policy;
    expect(rest).toEqual(SHARED);
    expect(script).toEqual(["'self'"]);
    expect(ancestors).toEqual(["'none'"]);
    expect(policy["report-uri"]).toBeUndefined();
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expectStrict(policy);
  });
});
