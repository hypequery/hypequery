import { describe, expect, it } from "vitest";
import {
  clientRedirectUrl,
  isClientMetadataDocumentUrl,
  isRegistrableRedirectUri,
  presentedClient,
  tenantMcpRegistrationSchema,
} from "./client-registration";

describe("redirect URIs a client may register", () => {
  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "http://127.0.0.1:33418/callback",
    "http://localhost:6274/oauth/callback",
    "http://[::1]:8080/cb",
    "cursor://anysphere.cursor-retrieval/oauth/user-hypequery/callback",
    "com.example.app:/oauth",
  ])("allows %s", (uri) => expect(isRegistrableRedirectUri(uri)).toBe(true));

  it.each([
    "http://evil.example/callback",
    "https://example.com/cb#fragment",
    "https://user:pass@example.com/cb",
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "not a url",
  ])("refuses %s", (uri) => expect(isRegistrableRedirectUri(uri)).toBe(false));
});

describe("registration metadata", () => {
  it("defaults to a public authorization-code client", () => {
    const parsed = tenantMcpRegistrationSchema.parse({ redirect_uris: ["https://a.example/cb"] });
    expect(parsed.token_endpoint_auth_method).toBe("none");
  });

  it("refuses other grants and response types", () => {
    for (const extra of [{ grant_types: ["client_credentials"] }, { response_types: ["token"] }]) {
      expect(
        tenantMcpRegistrationSchema.safeParse({ redirect_uris: ["https://a.example/cb"], ...extra })
          .success,
      ).toBe(false);
    }
  });
});

describe("client ID metadata document URLs", () => {
  it("accepts a canonical https URL with a path only", () => {
    expect(isClientMetadataDocumentUrl("https://claude.ai/oauth/mcp-client.json")).toBe(true);
    expect(isClientMetadataDocumentUrl("https://claude.ai/")).toBe(false);
    expect(isClientMetadataDocumentUrl("http://claude.ai/client.json")).toBe(false);
    expect(isClientMetadataDocumentUrl("hqmci_0123")).toBe(false);
  });
});

describe("the redirect back to the client", () => {
  it("adds parameters without dropping the URI's own query", () => {
    const url = new URL(
      clientRedirectUrl("https://a.example/cb?x=1", { code: "c", state: null, iss: "https://i" }),
    );
    expect(url.searchParams.get("x")).toBe("1");
    expect(url.searchParams.get("code")).toBe("c");
    expect(url.searchParams.has("state")).toBe(false);
  });
});

describe("client authentication on the token endpoint", () => {
  const request = (headers: Record<string, string> = {}) =>
    new Request("https://acme.hypequery.app/oauth/token", { method: "POST", headers });

  it("reads HTTP Basic, form secrets, or a public client", () => {
    const basic = Buffer.from("hqmci_a:s%3Acret").toString("base64");
    expect(
      presentedClient(request({ authorization: `Basic ${basic}` }), new URLSearchParams()),
    ).toEqual({ clientId: "hqmci_a", clientSecret: "s:cret", method: "client_secret_basic" });
    expect(
      presentedClient(request(), new URLSearchParams({ client_id: "c", client_secret: "s" })),
    ).toEqual({ clientId: "c", clientSecret: "s", method: "client_secret_post" });
    expect(presentedClient(request(), new URLSearchParams({ client_id: "c" }))).toEqual({
      clientId: "c",
      clientSecret: null,
      method: "none",
    });
  });

  it("refuses two methods at once or a client_id that disagrees", () => {
    const basic = `Basic ${Buffer.from("a:b").toString("base64")}`;
    expect(
      presentedClient(
        request({ authorization: basic }),
        new URLSearchParams({ client_secret: "x" }),
      ),
    ).toBeNull();
    expect(
      presentedClient(request({ authorization: basic }), new URLSearchParams({ client_id: "z" })),
    ).toBeNull();
    expect(
      presentedClient(request({ authorization: "Bearer x" }), new URLSearchParams()),
    ).toBeNull();
  });
});
