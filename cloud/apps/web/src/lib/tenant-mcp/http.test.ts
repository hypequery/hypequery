import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/auth", () => ({ auth: {} }));

import { GET as appResourceMetadata } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { clientRedirectUrl } from "./client-registration";
import { tenantResponseIssuer } from "./http";

const APP = "https://cloud.hypequery.test";
const CUSTOMER_ORIGIN = "https://acme-analytics.hypequery.app";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the iss on a tenant sign-in's redirect (RFC 9207)", () => {
  it("is the app's authorization server issuer for a sign-in started from the app", async () => {
    vi.stubEnv("BETTER_AUTH_URL", `${APP}/`);
    // What a client of the app's /mcp is told its authorization server is.
    const metadata = (await appResourceMetadata(
      new Request(`${APP}/.well-known/oauth-protected-resource/mcp`),
    ).json()) as { authorization_servers: string[] };
    const [advertised] = metadata.authorization_servers;
    expect(advertised).toBe(`${APP}/api/auth`);

    const returned = new URL(
      clientRedirectUrl(REDIRECT, {
        code: "hqmcc_code",
        state: "s1",
        iss: tenantResponseIssuer("app", CUSTOMER_ORIGIN),
      }),
    );
    expect(returned.searchParams.get("iss")).toBe(advertised);
    // Never the bare origin, which is no authorization server's issuer.
    expect(returned.searchParams.get("iss")).not.toBe(APP);
  });

  it("is the customer origin for its own sign-ins", () => {
    vi.stubEnv("BETTER_AUTH_URL", APP);
    expect(tenantResponseIssuer("customer_origin", CUSTOMER_ORIGIN)).toBe(CUSTOMER_ORIGIN);
  });

  it("falls back to the customer origin when the app has no canonical origin", () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    expect(tenantResponseIssuer("app", CUSTOMER_ORIGIN)).toBe(CUSTOMER_ORIGIN);
  });
});
