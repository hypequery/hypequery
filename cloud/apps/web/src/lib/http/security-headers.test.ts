import { describe, expect, it } from "vitest";

import {
  contentSecurityPolicy,
  contentSecurityPolicyHeader,
  createNonce,
  CSP_REPORT_PATH,
  cspEnforced,
  embedSecurityHeaders,
  securityHeaderRules,
  securityHeaders,
} from "../../../security-headers.mjs";

const record = (headers: readonly { key: string; value: string }[]) =>
  Object.fromEntries(headers.map(({ key, value }) => [key, value]));
const asRecord = (production: boolean, enforce = false) =>
  record(securityHeaders(production, { withCsp: true, enforce }));
const nonce = "rAnD0mN0nce+value/123==";

describe("HTTP security headers", () => {
  it("enforces low-risk browser protections", () => {
    expect(asRecord(false)).toMatchObject({
      "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
  });

  it("keeps the app CSP report-only by default outside production, reporting violations, with the request's nonce", () => {
    const header = contentSecurityPolicyHeader({ nonce, enforce: false, development: false });
    expect(header.key).toBe("Content-Security-Policy-Report-Only");
    expect(header.value).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic';`);
    expect(header.value).not.toContain("unsafe-eval");
    expect(header.value).toContain("frame-ancestors 'none'");
    // Google sign-in is a full-page redirect, so nothing frames Google.
    expect(header.value).not.toContain("accounts.google.com");
    expect(header.value).toContain("frame-src 'self';");
    expect(header.value).toContain(`report-uri ${CSP_REPORT_PATH}`);
    expect(header.value).not.toContain("report-to");
  });

  it("enforces the same policy when switched on, by 1 or true in any case", () => {
    const header = contentSecurityPolicyHeader({ nonce, enforce: true, development: false });
    expect(header).toEqual({
      key: "Content-Security-Policy",
      value: contentSecurityPolicy({ nonce }),
    });
    expect(["true", "TRUE", "1"].map((value) => cspEnforced(value, false))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("enforces by default in production, with CSP_ENFORCE=false as the explicit opt-out", () => {
    // Production builds (Vercel production and previews, `next start`).
    for (const value of [undefined, "", "  ", "true", "1", "yes", "flase"]) {
      expect(cspEnforced(value, true), String(value)).toBe(true);
    }
    for (const value of ["false", "FALSE", "0", " false "]) {
      expect(cspEnforced(value, true), value).toBe(false);
    }
    // Development and tests stay report-only unless switched on.
    for (const value of [undefined, "", "false", "yes"]) {
      expect(cspEnforced(value, false), String(value)).toBe(false);
    }
    expect(cspEnforced("true", false)).toBe(true);
  });

  it("never lets inline script run: no 'unsafe-inline' in script-src, nonce or not", () => {
    for (const policy of [contentSecurityPolicy({ nonce }), contentSecurityPolicy()]) {
      const scriptSrc = policy.split("; ").find((directive) => directive.startsWith("script-src"));
      expect(scriptSrc).not.toContain("unsafe-inline");
    }
    expect(contentSecurityPolicy()).toContain("script-src 'self';");
    // Styles keep 'unsafe-inline' and never get the nonce, which would disable it.
    expect(contentSecurityPolicy({ nonce })).toContain("style-src 'self' 'unsafe-inline';");
    expect(contentSecurityPolicy({ nonce, development: true })).toContain("'unsafe-eval'");
  });

  it("makes a fresh, well-formed nonce per call and refuses one that could add directives", () => {
    const [first, second] = [createNonce(), createNonce()];
    expect(first).not.toBe(second);
    expect(() => contentSecurityPolicy({ nonce: first })).not.toThrow();
    for (const bad of ["abc'; script-src *", "short", "x".repeat(20) + " 'unsafe-inline'"]) {
      expect(() => contentSecurityPolicy({ nonce: bad }), bad).toThrow();
    }
  });

  it("builds a policy naming the origins allowed to frame a page", () => {
    const policy = contentSecurityPolicy({
      frameAncestors: ["https://app.acme.com", "https://*.acme.com:8443", "'self'"],
    });
    expect(policy).toContain("frame-ancestors https://app.acme.com https://*.acme.com:8443 'self'");
    expect(policy).not.toContain("frame-ancestors 'none'");
    expect(contentSecurityPolicy({ report: false })).not.toContain("report-uri");
  });

  it("takes plain http connect-src origins on localhost only", () => {
    for (const origin of ["http://localhost:3000", "http://orders-123.localhost:3000"])
      expect(contentSecurityPolicy({ connectOrigins: [origin] })).toContain(` ${origin};`);
    for (const origin of [
      "http://orders.example.com",
      "http://localhost.example.com",
      "http://evillocalhost",
      "http://*.localhost:3000",
      "http://a.localhost:3000/path",
    ])
      expect(() => contentSecurityPolicy({ connectOrigins: [origin] }), origin).toThrow();
  });

  it("refuses frame-ancestors sources that could add directives or widen framing", () => {
    for (const source of [
      "https://a.com; report-uri https://evil.example",
      "* ; sandbox",
      "*",
      "https://a.com,https://b.com",
      "https://a.com/path",
      "'unsafe-inline'",
      "javascript:alert(1)",
      "",
    ]) {
      expect(() => contentSecurityPolicy({ frameAncestors: [source] }), source).toThrow();
    }
    expect(() => contentSecurityPolicy({ frameAncestors: [] })).toThrow();
    expect(() => contentSecurityPolicy({ frameAncestors: ["'none'", "https://a.com"] })).toThrow();
  });

  it("leaves the app and embed CSP to middleware, and gives the embed no X-Frame-Options", () => {
    const app = record(securityHeaders(true));
    expect(app["Content-Security-Policy"]).toBeUndefined();
    expect(app["Content-Security-Policy-Report-Only"]).toBeUndefined();
    const headers = record(embedSecurityHeaders(true));
    expect(headers["X-Frame-Options"]).toBeUndefined();
    expect(headers["Content-Security-Policy"]).toBeUndefined();
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Strict-Transport-Security"]).toBe("max-age=31536000");
  });

  it("sends HSTS only in production", () => {
    expect(asRecord(false)["Strict-Transport-Security"]).toBeUndefined();
    expect(asRecord(true)["Strict-Transport-Security"]).toBe("max-age=31536000");
  });
});

describe("header rules", () => {
  const [app, customer, customerCsp, embedRoot, embedPaths] = securityHeaderRules(true);
  // next.config's `/(...)` sources are path-to-regexp groups; the app rule's
  // group is a plain regular expression over the path.
  const appPattern = new RegExp(`^${app!.source}$`);
  const host = new RegExp(`^${customer!.has![0]!.value}$`);

  it("excludes only the embed path from the app rule", () => {
    for (const path of ["/", "/login", "/embedded", "/api/embed/tokens", "/keys/embed"]) {
      expect(appPattern.test(path), path).toBe(true);
    }
    for (const path of ["/embed", "/embed/", "/embed/acme/production"]) {
      expect(appPattern.test(path), path).toBe(false);
    }
    expect([embedRoot!.source, embedPaths!.source]).toEqual(["/embed", "/embed/:path*"]);
    expect(record(embedPaths!.headers)["X-Frame-Options"]).toBeUndefined();
  });

  it("gives customer hosts a CSP without a report endpoint", () => {
    for (const name of ["acme.hypequery.app", "hypequery.app"]) expect(host.test(name)).toBe(true);
    for (const name of ["cloud.hypequery.com", "evilhypequery.app.example.com"]) {
      expect(host.test(name), name).toBe(false);
    }
    const policy = record(customerCsp!.headers)["Content-Security-Policy-Report-Only"];
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("report-uri");
    expect(record(customer!.headers)["X-Frame-Options"]).toBe("DENY");
    expect(customerCsp!.has).toEqual(customer!.has);
    expect(app!.missing).toEqual(customer!.has);
    expect(embedPaths!.missing).toEqual(customer!.has);
  });

  it("leaves the CSP to a customer host's sign-in pages", () => {
    expect(Object.keys(record(customer!.headers)).join()).not.toContain("Content-Security-Policy");
    const pattern = new RegExp(`^${customerCsp!.source}$`);
    for (const path of ["/oauth/authorize", "/oauth/authorize/confirm", "/oauth/callback"])
      expect(pattern.test(path), path).toBe(false);
    for (const path of ["/", "/mcp", "/oauth/token", "/oauth/authorized", "/v1/oauth/authorize"])
      expect(pattern.test(path), path).toBe(true);
  });
});
