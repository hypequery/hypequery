import { afterEach, describe, expect, it, vi } from "vitest";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import {
  bearerChallenge,
  buildProtectedResourceMetadata,
  mcpResourceIdentifier,
  protectedResourceMetadataPath,
} from "./protected-resource";

const RESOURCE_PATH = "/api/gateway/acme/mcp";

afterEach(() => vi.unstubAllEnvs());

describe("MCP protected resource metadata", () => {
  it("inserts the well-known segment ahead of the resource path", () => {
    // RFC 9728 §3.1: the segment goes before the path, not after the host or on
    // the end. A client that guesses either of those finds nothing.
    expect(protectedResourceMetadataPath(RESOURCE_PATH)).toBe(
      "/.well-known/oauth-protected-resource/api/gateway/acme/mcp",
    );
  });

  it("builds the resource identifier from configuration, not the request Host", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.example.com");

    // A forwarded Host header must not be able to redirect a client to another
    // origin to authenticate against.
    expect(mcpResourceIdentifier(RESOURCE_PATH)).toBe(
      "https://cloud.example.com/api/gateway/acme/mcp",
    );
  });

  it("has no identifier to publish when the canonical origin is unusable", () => {
    expect(mcpResourceIdentifier(RESOURCE_PATH, "")).toBeUndefined();
    expect(mcpResourceIdentifier(RESOURCE_PATH, "not-a-url")).toBeUndefined();
  });

  it("advertises the scope and bearer method a client needs", () => {
    const metadata = buildProtectedResourceMetadata("https://cloud.example.com/mcp");

    expect(metadata).toEqual({
      resource: "https://cloud.example.com/mcp",
      scopes_supported: [MCP_REQUIRED_SCOPE],
      bearer_methods_supported: ["header"],
    });
    expect(metadata).not.toHaveProperty("authorization_servers");
  });

  // Clients discover the app's authorization server from here.
  it("names the authorization server when one is configured", () => {
    expect(
      buildProtectedResourceMetadata(
        "https://cloud.example.com/mcp",
        undefined,
        "https://cloud.example.com",
      ),
    ).toMatchObject({ authorization_servers: ["https://cloud.example.com"] });
  });

  describe("the challenge a refusal carries", () => {
    it("points at the metadata so a client can bootstrap", () => {
      expect(bearerChallenge("https://cloud.example.com/.well-known/x")).toBe(
        'Bearer resource_metadata="https://cloud.example.com/.well-known/x"',
      );
    });

    it("names the failure a client can act on", () => {
      expect(bearerChallenge("https://x/y", "insufficient_scope")).toBe(
        'Bearer error="insufficient_scope", resource_metadata="https://x/y"',
      );
      expect(bearerChallenge("https://x/y", "invalid_token")).toContain('error="invalid_token"');
    });

    it("stays a valid header when there is no metadata to point at", () => {
      expect(bearerChallenge(undefined)).toBe("Bearer");
      expect(bearerChallenge(undefined, "invalid_token")).toBe('Bearer error="invalid_token"');
    });

    it("cannot be broken out of by a value it quotes", () => {
      const challenge = bearerChallenge('https://x/"y\\z', "invalid_token", 'a "quoted" reason');

      expect(challenge).toContain('resource_metadata="https://x/\\"y\\\\z"');
      expect(challenge).toContain('error_description="a \\"quoted\\" reason"');
    });
  });
});
