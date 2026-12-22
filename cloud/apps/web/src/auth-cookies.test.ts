import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostOnlyCookieProblems } from "@/lib/http/host-only-cookie";

/**
 * The real Better Auth instance, built with production configuration,
 * makes every cookie host-only. The isolation suite proves the same through
 * the handler's Set-Cookie headers (session-cookies.isolation.test.ts).
 */
describe("Better Auth cookie attributes", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://cloud:cloud@127.0.0.1:5432/cloud");
    vi.stubEnv("BETTER_AUTH_SECRET", "unit-test-secret-not-for-production-use");
    vi.stubEnv("BETTER_AUTH_URL", "https://app.hypequery.com");
    vi.stubEnv("AUTH_RESEND_KEY", "re_unit_placeholder");
    vi.stubEnv("EMAIL_FROM", "unit@example.com");
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_AUTH_ENABLED", "true");
    vi.stubEnv("GOOGLE_CLIENT_ID", "unit-google-client");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "unit-google-secret");
    vi.stubEnv("AWS_REGION", "eu-west-1");
    vi.stubEnv("CLICKHOUSE_KMS_KEY_ID", "alias/unit");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("never sets a cookie Domain and keeps every cookie Secure, HttpOnly and Lax", async () => {
    const { auth } = await import("@/auth");
    const context = await auth.$context;

    expect(context.options.advanced?.crossSubDomainCookies?.enabled).toBe(false);
    const cookies = [
      ...Object.values(context.authCookies),
      // Plugins and social sign-in build their cookies (OAuth state, consent
      // prompts) through the same factory.
      context.createAuthCookie("state"),
      context.createAuthCookie("oauth_login_prompt"),
    ];
    for (const cookie of cookies) {
      expect(cookie.name).toMatch(/^__Secure-better-auth\./);
      expect(cookie.attributes).toMatchObject({
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      });
      expect(cookie.attributes.domain, cookie.name).toBeUndefined();
    }
    // A cold import of the full auth module can pass 5s when the whole suite
    // runs in parallel.
  }, 30_000);
});

describe("hostOnlyCookieProblems", () => {
  it("accepts a host-only production cookie", () => {
    expect(
      hostOnlyCookieProblems(
        "__Secure-better-auth.session_token=abc; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Lax",
        { secure: true },
      ),
    ).toEqual([]);
  });

  it("reports a Domain and every missing attribute", () => {
    expect(
      hostOnlyCookieProblems("session=abc; Domain=.hypequery.app; Path=/api", { secure: true }),
    ).toEqual([
      "session sets Domain=.hypequery.app",
      "session is not HttpOnly",
      "session is not SameSite=Lax or Strict",
      "session is not Path=/",
      "session is not Secure",
    ]);
  });
});
