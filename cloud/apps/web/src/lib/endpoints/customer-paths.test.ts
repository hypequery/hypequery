import { describe, expect, it } from "vitest";
import { isCustomerOAuthPath, isReservedCustomerPath } from "./customer-paths";

describe("reserved customer paths", () => {
  it.each([
    "/mcp",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/jwks.json",
    "/oauth",
    "/oauth/authorize",
    "/oauth/token",
    "/oauth/anything/below",
    "/embed/tokens",
    "/embed/threads/abc",
    // Everything under /embed: the customer-host router 404s what it doesn't know.
    "/embed",
    "/embed/revenue",
    "/embed/analyses/x",
  ])("reserves %s", (pathname) => {
    expect(isReservedCustomerPath(pathname)).toBe(true);
  });

  it.each(["/api/orders", "/oauthx", "/oauth-callback", "/mcp/x", "/embedded", "/embed-revenue"])(
    "leaves %s to published datasets",
    (pathname) => {
      expect(isReservedCustomerPath(pathname)).toBe(false);
    },
  );

  it("recognises the tenant authorization server's paths", () => {
    expect(isCustomerOAuthPath("/oauth/callback")).toBe(true);
    expect(isCustomerOAuthPath("/oauthcallback")).toBe(false);
  });
});
