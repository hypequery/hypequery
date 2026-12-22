import { describe, expect, it } from "vitest";
import { oidcDiscoveryUrl, parseOidcDiscovery } from "./oidc-discovery";

const issuer = "https://acme.eu.auth0.com/";
const document = {
  issuer,
  authorization_endpoint: "https://acme.eu.auth0.com/authorize",
  token_endpoint: "https://acme.eu.auth0.com/oauth/token",
  jwks_uri: "https://acme.eu.auth0.com/.well-known/jwks.json",
  response_types_supported: ["code", "id_token"],
  code_challenge_methods_supported: ["S256", "plain"],
  id_token_signing_alg_values_supported: ["HS256", "RS256"],
  token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
  scopes_supported: ["openid", "profile", "offline_access"],
};

describe("OIDC discovery", () => {
  it("builds the well-known URL from an issuer with or without a trailing slash", () => {
    expect(oidcDiscoveryUrl(issuer)).toBe(
      "https://acme.eu.auth0.com/.well-known/openid-configuration",
    );
    expect(oidcDiscoveryUrl("https://clerk.acme.com")).toBe(
      "https://clerk.acme.com/.well-known/openid-configuration",
    );
  });

  it("keeps the endpoints and only asymmetric ID token algorithms", () => {
    expect(parseOidcDiscovery(document, issuer)).toEqual({
      issuer,
      authorizationEndpoint: document.authorization_endpoint,
      tokenEndpoint: document.token_endpoint,
      jwksUri: document.jwks_uri,
      idTokenAlgorithms: ["RS256"],
      tokenEndpointAuthMethod: "client_secret_basic",
      offlineAccess: true,
    });
  });

  it.each([
    ["a different issuer", { issuer: "https://evil.example/" }, "issuer-mismatch"],
    ["an http endpoint", { token_endpoint: "http://acme.example/token" }, "endpoints"],
    ["no code flow", { response_types_supported: ["id_token"] }, "no-code-flow"],
    ["no S256", { code_challenge_methods_supported: ["plain"] }, "no-pkce"],
    [
      "only HMAC signing",
      { id_token_signing_alg_values_supported: ["HS256"] },
      "no-asymmetric-signing",
    ],
    [
      "no secret auth",
      { token_endpoint_auth_methods_supported: ["private_key_jwt"] },
      "no-secret-auth",
    ],
  ])("refuses %s", (_, change, problem) => {
    expect(parseOidcDiscovery({ ...document, ...change }, issuer)).toBe(problem);
  });
});
