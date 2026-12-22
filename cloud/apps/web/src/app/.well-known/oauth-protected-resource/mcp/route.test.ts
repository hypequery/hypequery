import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import { GET } from "./route";

const ISSUER = "https://cloud.hypequery.com";

async function metadataAt(url: string, host = new URL(url).host) {
  const response = GET(new Request(url, { headers: { host } }));
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

describe("the connector's protected resource metadata", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("names the app origin's /mcp and the app's authorization server by default", async () => {
    vi.stubEnv("BETTER_AUTH_URL", ISSUER);
    const body = await metadataAt(`${ISSUER}/.well-known/oauth-protected-resource/mcp`);
    expect(body).toMatchObject({
      resource: `${ISSUER}/mcp`,
      authorization_servers: [`${ISSUER}/api/auth`],
      scopes_supported: expect.arrayContaining(["data:read", "offline_access"]),
      resource_name: "hypequery",
      resource_documentation: "https://hypequery.com/docs",
    });
    expect(body).not.toHaveProperty("resource_policy_uri");
  });

  it("names the app origin's /mcp when asked there, and the legal links once configured", async () => {
    vi.stubEnv("BETTER_AUTH_URL", ISSUER);
    vi.stubEnv("HYPEQUERY_APP_MCP_ORIGIN", "https://mcp.hypequery.com");
    vi.stubEnv("HYPEQUERY_PRIVACY_POLICY_URL", "https://hypequery.com/privacy");
    vi.stubEnv("HYPEQUERY_TERMS_URL", "https://hypequery.com/terms");
    expect(
      await metadataAt("https://mcp.hypequery.com/.well-known/oauth-protected-resource/mcp"),
    ).toMatchObject({
      resource: "https://mcp.hypequery.com/mcp",
      // Sign-in stays on the app, where its cookies live.
      authorization_servers: [`${ISSUER}/api/auth`],
      resource_policy_uri: "https://hypequery.com/privacy",
      resource_tos_uri: "https://hypequery.com/terms",
    });
    expect(await metadataAt(`${ISSUER}/.well-known/oauth-protected-resource/mcp`)).toMatchObject({
      resource: `${ISSUER}/mcp`,
    });
  });

  it("is not found without an issuer", () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    expect(GET(new Request(`${ISSUER}/.well-known/oauth-protected-resource/mcp`)).status).toBe(404);
  });
});
