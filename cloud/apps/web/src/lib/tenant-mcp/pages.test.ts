import { describe, expect, it } from "vitest";
import { escapeHtml } from "@/lib/text/html-escape";
import { consentPage, htmlResponse, redirectDestination } from "./pages";
import {
  browserBindingCookie,
  cspSourceFor,
  isSameOriginPost,
  oauthError,
  readBrowserBinding,
} from "./http";

describe("consent page", () => {
  it("escapes what the client chose to call itself", () => {
    const html = consentPage({
      requestId: "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b",
      clientName: '<script>alert("x")</script>',
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      customerOrigin: "https://acme.hypequery.app",
      providerHost: "acme.eu.auth0.com",
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain(escapeHtml('<script>alert("x")</script>'));
    expect(html).toContain("claude.ai");
    expect(html).toContain('action="/oauth/authorize/confirm"');
  });

  it("names where a redirect goes, scheme included for apps", () => {
    expect(redirectDestination("https://claude.ai/cb")).toBe("claude.ai");
    expect(redirectDestination("cursor://anysphere.cursor/cb")).toBe("cursor://anysphere.cursor");
  });

  it("runs no script, can't be framed, and posts only where allowed", () => {
    const csp = htmlResponse("<p>x</p>", { formActions: ["https://idp.example"] }).headers.get(
      "content-security-policy",
    )!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://idp.example");
    expect(csp).not.toContain("script-src");
  });
});

describe("tenant OAuth HTTP pieces", () => {
  const id = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";

  it("binds a sign-in to a host-only, http-only cookie per request", () => {
    const cookie = browserBindingCookie(id, "hqmcb_x", 600);
    expect(cookie).toMatch(/^__Host-hqmcb_/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    const request = new Request("https://acme.hypequery.app/oauth/callback", {
      headers: { cookie: `other=1; __Host-hqmcb_${id}=hqmcb_x` },
    });
    expect(readBrowserBinding(request, id)).toBe("hqmcb_x");
    expect(readBrowserBinding(request, "7d0c2c1e-3b8a-4f6e-9a51-000000000000")).toBeNull();
  });

  it("accepts a form post only from this origin", () => {
    const post = (headers: Record<string, string>) =>
      new Request("https://acme.hypequery.app/oauth/authorize/confirm", {
        method: "POST",
        headers,
      });
    expect(
      isSameOriginPost(
        post({ origin: "https://acme.hypequery.app" }),
        "https://acme.hypequery.app",
      ),
    ).toBe(true);
    expect(
      isSameOriginPost(post({ origin: "https://evil.example" }), "https://acme.hypequery.app"),
    ).toBe(false);
    expect(
      isSameOriginPost(post({ "sec-fetch-site": "cross-site" }), "https://acme.hypequery.app"),
    ).toBe(false);
    expect(
      isSameOriginPost(post({ "sec-fetch-site": "same-origin" }), "https://acme.hypequery.app"),
    ).toBe(true);
  });

  it("answers OAuth errors with their conventional status", async () => {
    const error = oauthError("invalid_client", "No.");
    expect(error.status).toBe(401);
    expect(error.headers.get("cache-control")).toBe("no-store");
    expect(await error.json()).toEqual({ error: "invalid_client", error_description: "No." });
    expect(oauthError("invalid_grant", "No.").status).toBe(400);
  });

  it("derives form-action sources from redirect URIs", () => {
    expect(cspSourceFor("https://claude.ai/cb?x=1")).toBe("https://claude.ai");
    expect(cspSourceFor("cursor://x/cb")).toBe("cursor:");
    expect(cspSourceFor("nonsense")).toBeNull();
  });
});
