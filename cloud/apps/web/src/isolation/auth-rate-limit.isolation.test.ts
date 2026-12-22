import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Security assessment 2026-12, against a real Better Auth and database with
 * production rate limiting on. See auth-rate-limit.test.ts for the address.
 */
describe("Better Auth rate limits on token introspection", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_URL", "https://app.hypequery.com");
    vi.stubEnv("AWS_REGION", "eu-west-1");
    vi.stubEnv("CLICKHOUSE_KMS_KEY_ID", "alias/unit");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const introspection = (headers: Record<string, string> = {}) =>
    new Request("https://app.hypequery.com/api/auth/oauth2/introspect", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams({
        token: "hqmcp_not-a-token",
        client_id: "unit-client",
        client_secret: "unit-secret",
      }),
    });

  // Well past any limit Better Auth or its OAuth plugin sets on the path, so
  // the tests don't depend on what those limits are.
  const ATTEMPTS = 300;

  // Every member MCP request introspects its token. Through `auth.handler`
  // those calls carried no client address and shared one bucket (#576 moved
  // them in-process); they must never be limited.
  it("never rate limits the app's own token introspection", async () => {
    const { introspectInProcess } = await import("@/lib/mcp-oauth/introspection");
    for (let i = 0; i < ATTEMPTS; i += 1) {
      const response = await introspectInProcess({
        token: "hqmcp_not-a-token",
        client_id: "unit-client",
        client_secret: "unit-secret",
      });
      expect(response.status).not.toBe(429);
    }
  }, 120_000);

  /** How many requests from one stamped address pass before the first 429, if any does. */
  async function admittedBefore429(address: string) {
    const [{ auth }, { CLIENT_ADDRESS_HEADER }] = await Promise.all([
      import("@/auth"),
      import("@/lib/http/client-address"),
    ]);
    for (let i = 0; i < ATTEMPTS; i += 1) {
      const response = await auth.handler(introspection({ [CLIENT_ADDRESS_HEADER]: address }));
      if (response.status === 429) return i;
    }
    return null;
  }

  it("rate limits an outside caller's introspection, per client", async () => {
    const first = await admittedBefore429("203.0.113.7");
    expect(first).not.toBeNull();
    // Another client starts with a full allowance.
    expect(await admittedBefore429("198.51.100.9")).toBe(first);
  }, 120_000);

  // With no address the app trusts, the auth route stamps "unknown": Better Auth
  // can't read it as an address, so the request is limited in a shared bucket
  // rather than not limited at all.
  it("still limits a caller whose address is unknown", async () => {
    expect(await admittedBefore429("unknown")).not.toBeNull();
  }, 120_000);
});
