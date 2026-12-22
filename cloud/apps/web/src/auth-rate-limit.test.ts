import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getIP } from "better-auth/api";

/**
 * Security assessment 2026-12: behind Google's load balancer every request
 * carries `x-forwarded-for: <client>, <load balancer>`. Better Auth reads the
 * client from `x-forwarded-for` only when it holds one address (or it is told
 * the proxy ranges), so in production it found none and rate limited every
 * caller in one shared bucket per path: five magic-link requests a minute,
 * from anyone, refused every sign-in. The auth route now stamps the address
 * `clientAddress()` trusts into its own header, and Better Auth reads only that.
 */
describe("Better Auth rate-limit keys", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://cloud:cloud@127.0.0.1:5432/cloud");
    vi.stubEnv("BETTER_AUTH_SECRET", "unit-test-secret-not-for-production-use");
    vi.stubEnv("BETTER_AUTH_URL", "https://app.hypequery.com");
    vi.stubEnv("AUTH_RESEND_KEY", "re_unit_placeholder");
    vi.stubEnv("EMAIL_FROM", "unit@example.com");
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_AUTH_ENABLED", "false");
    vi.stubEnv("AWS_REGION", "eu-west-1");
    vi.stubEnv("CLICKHOUSE_KMS_KEY_ID", "alias/unit");
    vi.stubEnv("HYPEQUERY_TRUSTED_PROXY_HOPS", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const behindLoadBalancer = (client: string, extra: Record<string, string> = {}) =>
    new Request("https://app.hypequery.com/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "x-forwarded-for": `${client}, 34.120.1.1`, ...extra },
    });

  it("keys two clients behind the load balancer apart", async () => {
    const [{ auth }, { withClientAddress }] = await Promise.all([
      import("@/auth"),
      import("@/lib/http/client-address"),
    ]);
    const { options } = await auth.$context;

    const first = getIP(withClientAddress(behindLoadBalancer("203.0.113.7")), options);
    const second = getIP(withClientAddress(behindLoadBalancer("198.51.100.9")), options);

    expect(first).toBe("203.0.113.7");
    expect(second).toBe("198.51.100.9");
  }, 30_000);

  it("ignores an address the client wrote itself", async () => {
    const [{ auth }, { withClientAddress, CLIENT_ADDRESS_HEADER }] = await Promise.all([
      import("@/auth"),
      import("@/lib/http/client-address"),
    ]);
    const { options } = await auth.$context;

    // A forged first hop and a forged header of our own: neither is used.
    const forged = new Request("https://app.hypequery.com/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: {
        "x-forwarded-for": "10.9.9.9, 203.0.113.7, 34.120.1.1",
        [CLIENT_ADDRESS_HEADER]: "192.0.2.55",
      },
    });

    // Only the auth route passes a client's headers to Better Auth, and it
    // always replaces this one. The app's own calls build fresh requests.
    expect(getIP(withClientAddress(forged), options)).toBe("203.0.113.7");
  }, 30_000);

  it("keeps a POST body readable after stamping", async () => {
    const { withClientAddress } = await import("@/lib/http/client-address");
    const request = new Request("https://app.hypequery.com/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.7, 34.120.1.1", "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com" }),
    });

    await expect(withClientAddress(request).json()).resolves.toEqual({ email: "a@example.com" });
  });
});
