import { TokenVerificationUnavailableError } from "@/lib/mcp-oauth/introspection";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/mcp-oauth/provider-resource", () => ({
  MCP_RESOURCE_CLIENT_ID: "resource-client",
  mcpResourceClientSecret: () => "secret",
  registerProtectedResource: vi.fn(),
  ensureMcpOAuthResource: vi.fn(),
}));

import {
  authenticateConnectorToken,
  connectorResource,
  connectorScopesFrom,
  isConnectorResource,
} from "./oauth";

const ISSUER = "https://cloud.hypequery.com";

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_URL", ISSUER);
});

describe("connector resource", () => {
  it("is /mcp on the app origin, exactly", () => {
    expect(connectorResource(ISSUER)).toBe("https://cloud.hypequery.com/mcp");
    expect(isConnectorResource("https://cloud.hypequery.com/mcp", ISSUER)).toBe(true);
    expect(isConnectorResource("https://cloud.hypequery.com/mcp?x=1", ISSUER)).toBe(false);
    expect(isConnectorResource("https://evil.example/mcp", ISSUER)).toBe(false);
    expect(isConnectorResource("https://cloud.hypequery.com/api/gateway/a/b/mcp", ISSUER)).toBe(
      false,
    );
  });

  it("also answers to /mcp on the app origin once it is configured", () => {
    vi.stubEnv("HYPEQUERY_APP_MCP_ORIGIN", "https://mcp.hypequery.com");
    try {
      expect(connectorResource(ISSUER)).toBe("https://mcp.hypequery.com/mcp");
      expect(isConnectorResource("https://mcp.hypequery.com/mcp", ISSUER)).toBe(true);
      expect(isConnectorResource("https://cloud.hypequery.com/mcp", ISSUER)).toBe(true);
      expect(isConnectorResource("https://mcp.hypequery.com/", ISSUER)).toBe(false);
      expect(isConnectorResource("https://other.hypequery.com/mcp", ISSUER)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv("BETTER_AUTH_URL", ISSUER);
    }
  });

  it("keeps only connector scopes from a requested scope string", () => {
    expect(connectorScopesFrom("data:read offline_access mcp:invoke manage:write")).toEqual([
      "data:read",
      "manage:write",
    ]);
    expect(connectorScopesFrom(undefined)).toEqual([]);
  });
});

describe("authenticateConnectorToken", () => {
  const grant = {
    id: "grant-id",
    organizationId: "organization-id",
    organizationSlug: "acme",
    scopes: ["data:read", "manage:read"],
    role: "member",
  };
  const active = {
    active: true,
    aud: "https://cloud.hypequery.com/mcp",
    sub: "user-id",
    client_id: "client-id",
    scope: "data:read manage:read manage:write offline_access",
  };

  it("acts as the member with the scopes both the token and the grant carry", async () => {
    const liveGrant = vi.fn().mockResolvedValue(grant);
    const caller = await authenticateConnectorToken("hqmcp_token", {
      introspect: async () => active,
      liveGrant,
    });

    expect(liveGrant).toHaveBeenCalledWith("user-id", "client-id");
    expect(caller).toEqual({
      actor: {
        userId: "user-id",
        organizationId: "organization-id",
        organizationSlug: "acme",
        role: "member",
        via: "oauth",
        connectorGrant: { id: "grant-id" },
      },
      scopes: ["data:read", "manage:read"],
    });
  });

  it("refuses a token for another resource, an inactive token, or a revoked grant", async () => {
    const liveGrant = async () => grant;
    await expect(
      authenticateConnectorToken("hqmcp_token", {
        introspect: async () => ({
          ...active,
          aud: "https://cloud.hypequery.com/api/gateway/a/b/mcp",
        }),
        liveGrant,
      }),
    ).resolves.toBeNull();
    await expect(
      authenticateConnectorToken("hqmcp_token", {
        introspect: async () => ({ ...active, active: false }),
        liveGrant,
      }),
    ).resolves.toBeNull();
    await expect(
      authenticateConnectorToken("hqmcp_token", {
        introspect: async () => active,
        liveGrant: async () => undefined,
      }),
    ).resolves.toBeNull();
  });

  it("binds a token to the connector's identifier on the origin it was presented to", async () => {
    vi.stubEnv("HYPEQUERY_APP_MCP_ORIGIN", "https://mcp.hypequery.com");
    try {
      const liveGrant = async () => grant;
      const onApp = { ...active, aud: "https://mcp.hypequery.com/mcp" };
      // Unspecified: the canonical identifier, now the app origin's.
      await expect(
        authenticateConnectorToken("hqmcp_token", { introspect: async () => onApp, liveGrant }),
      ).resolves.not.toBeNull();
      await expect(
        authenticateConnectorToken("hqmcp_token", {
          introspect: async () => onApp,
          liveGrant,
          audience: "https://cloud.hypequery.com/mcp",
        }),
      ).resolves.toBeNull();
      await expect(
        authenticateConnectorToken("hqmcp_token", {
          introspect: async () => active,
          liveGrant,
          audience: "https://cloud.hypequery.com/mcp",
        }),
      ).resolves.not.toBeNull();
      // An audience that isn't the connector's is refused before the provider is asked.
      const introspect = vi.fn(async () => ({ ...active, aud: "https://evil.example/mcp" }));
      await expect(
        authenticateConnectorToken("hqmcp_token", {
          introspect,
          liveGrant,
          audience: "https://evil.example/mcp",
        }),
      ).resolves.toBeNull();
      expect(introspect).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv("BETTER_AUTH_URL", ISSUER);
    }
  });

  it("throws, rather than refusing the token, when it can't be checked right now", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      authenticateConnectorToken("hqmcp_token", {
        introspect: async () => null,
        liveGrant: async () => grant,
      }),
    ).rejects.toBeInstanceOf(TokenVerificationUnavailableError);
    await expect(
      authenticateConnectorToken("hqmcp_token", {
        introspect: async () => active,
        liveGrant: async () => {
          throw new Error("database unavailable");
        },
      }),
    ).rejects.toBeInstanceOf(TokenVerificationUnavailableError);
    warn.mockRestore();
  });

  it("refuses anything that isn't an OAuth access token without asking the provider", async () => {
    const introspect = vi.fn();
    await expect(authenticateConnectorToken("hqgw_v1_key", { introspect })).resolves.toBeNull();
    expect(introspect).not.toHaveBeenCalled();
  });
});
