import { describe, expect, it } from "vitest";
import {
  isOriginAllowed,
  normalizeAllowedOrigin,
  normalizeAllowedOrigins,
  requestOrigin,
} from "./origins";
import { contentSecurityPolicy } from "../../../security-headers.mjs";

describe("allowed origins", () => {
  it("keeps origins in canonical form", () => {
    expect(normalizeAllowedOrigin(" HTTPS://App.Acme.com/ ")).toBe("https://app.acme.com");
    expect(normalizeAllowedOrigin("https://app.acme.com:443")).toBe("https://app.acme.com");
    expect(normalizeAllowedOrigin("https://app.acme.com:8443")).toBe("https://app.acme.com:8443");
    expect(normalizeAllowedOrigin("https://*.acme.com")).toBe("https://*.acme.com");
    expect(normalizeAllowedOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeAllowedOrigin("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173");
    expect(normalizeAllowedOrigin("http://app.localhost")).toBe("http://app.localhost");
  });

  it("refuses anything that isn't a scheme and host, or would widen too far", () => {
    for (const value of [
      "http://app.acme.com",
      "https://app.acme.com/path",
      "https://user:pw@app.acme.com",
      "https://app.acme.com?x=1",
      "https://*.com",
      "https://*",
      "*",
      "https://*.localhost",
      "https://app.acme.com:0",
      "https://app.acme.com:70000",
      "https://app.acme.com; report-uri https://evil.example",
      "https://app.acme.com https://evil.example",
      "javascript:alert(1)",
      "https://-bad.acme.com",
      "https://app_acme.com",
      "http://[::1]:3000",
      "https://*.co.uk",
      "https://*.vercel.app",
      "https://*.github.io",
      "https://*.com",
      "https://*.2.3.4",
      "https://bücher.example",
      "",
    ]) {
      expect(normalizeAllowedOrigin(value), value).toBeNull();
    }
  });

  it("accepts registrable wildcards and punycode hosts", () => {
    expect(normalizeAllowedOrigin("https://*.acme.co.uk")).toBe("https://*.acme.co.uk");
    expect(normalizeAllowedOrigin("https://*.acme.vercel.app")).toBe("https://*.acme.vercel.app");
    expect(normalizeAllowedOrigin("https://xn--bcher-kva.example")).toBe(
      "https://xn--bcher-kva.example",
    );
  });

  it("only ever accepts what a frame-ancestors list can express", () => {
    const hosts = [
      "acme.com",
      "app.acme.co.uk",
      "localhost",
      "127.0.0.1",
      "a.localhost",
      "1.2.3.4",
      "[::1]",
      "x",
    ];
    const candidates = ["http", "https"].flatMap((scheme) =>
      ["", "*."].flatMap((wildcard) =>
        hosts.flatMap((host) =>
          ["", ":443", ":8443"].map((port) => `${scheme}://${wildcard}${host}${port}`),
        ),
      ),
    );
    for (const candidate of candidates) {
      const origin = normalizeAllowedOrigin(candidate);
      if (origin === null) continue;
      expect(() => contentSecurityPolicy({ frameAncestors: [origin] }), origin).not.toThrow();
    }
  });

  it("deduplicates a list and names what isn't an origin", () => {
    expect(normalizeAllowedOrigins(["https://a.com", "https://A.com/"])).toEqual({
      ok: true,
      origins: ["https://a.com"],
    });
    expect(normalizeAllowedOrigins(["https://a.com", "a.com"])).toEqual({
      ok: false,
      invalid: ["a.com"],
    });
  });

  it("matches request origins exactly or as a subdomain of a wildcard", () => {
    const allowed = ["https://app.acme.com", "https://*.acme.io", "http://localhost:3000"];
    expect(isOriginAllowed("https://app.acme.com", allowed)).toBe(true);
    expect(isOriginAllowed("https://eu.app.acme.io", allowed)).toBe(true);
    expect(isOriginAllowed("http://localhost:3000", allowed)).toBe(true);
    for (const origin of [
      "https://acme.io",
      "https://evilacme.io",
      "http://eu.acme.io",
      "https://eu.acme.io:8443",
      "https://app.acme.com.evil.example",
      "http://localhost:3001",
    ]) {
      expect(isOriginAllowed(origin, allowed), origin).toBe(false);
    }
  });

  it("reads the Origin header strictly", () => {
    expect(requestOrigin("https://App.acme.com")).toBe("https://app.acme.com");
    expect(requestOrigin("null")).toBeNull();
    expect(requestOrigin("file://")).toBeNull();
    expect(requestOrigin("not an origin")).toBeNull();
    expect(requestOrigin(null)).toBeNull();
  });
});
