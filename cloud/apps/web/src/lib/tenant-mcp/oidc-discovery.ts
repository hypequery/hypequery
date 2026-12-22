import { EMBED_JWT_ALGORITHMS } from "@/lib/embed-jwt/schemas";

export type OidcProviderMetadata = {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly idTokenAlgorithms: readonly string[];
  readonly tokenEndpointAuthMethod: "client_secret_basic" | "client_secret_post";
  /** Whether the provider says it issues refresh tokens for `offline_access`. */
  readonly offlineAccess: boolean;
};

/** Where OpenID Connect Discovery 1.0 puts an issuer's configuration. */
export function oidcDiscoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

function httpsEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function stringList(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;
}

export type OidcDiscoveryProblem =
  | "issuer-mismatch"
  | "endpoints"
  | "no-code-flow"
  | "no-pkce"
  | "no-asymmetric-signing"
  | "no-secret-auth";

/**
 * Checks a provider's discovery document. The `issuer` must equal the one the
 * member entered (Discovery §4.3), every endpoint must be https, the code flow
 * and S256 PKCE must be offered when the provider lists what it offers, and ID
 * tokens must be signed asymmetrically: a shared-secret signature would be
 * forgeable by anyone holding the client secret.
 */
export function parseOidcDiscovery(
  document: unknown,
  expectedIssuer: string,
): OidcProviderMetadata | OidcDiscoveryProblem {
  if (!document || typeof document !== "object" || Array.isArray(document)) return "endpoints";
  const doc = document as Record<string, unknown>;
  if (doc.issuer !== expectedIssuer) return "issuer-mismatch";
  if (
    !httpsEndpoint(doc.authorization_endpoint) ||
    !httpsEndpoint(doc.token_endpoint) ||
    !httpsEndpoint(doc.jwks_uri)
  ) {
    return "endpoints";
  }
  const responseTypes = stringList(doc.response_types_supported);
  if (responseTypes && !responseTypes.includes("code")) return "no-code-flow";
  const pkce = stringList(doc.code_challenge_methods_supported);
  if (pkce && !pkce.includes("S256")) return "no-pkce";
  const signing = stringList(doc.id_token_signing_alg_values_supported) ?? ["RS256"];
  const idTokenAlgorithms = (EMBED_JWT_ALGORITHMS as readonly string[]).filter((algorithm) =>
    signing.includes(algorithm),
  );
  if (idTokenAlgorithms.length === 0) return "no-asymmetric-signing";
  // client_secret_basic is the default when a provider doesn't say (Discovery §3).
  const authMethods = stringList(doc.token_endpoint_auth_methods_supported) ?? [
    "client_secret_basic",
  ];
  const tokenEndpointAuthMethod = authMethods.includes("client_secret_basic")
    ? "client_secret_basic"
    : authMethods.includes("client_secret_post")
      ? "client_secret_post"
      : null;
  if (tokenEndpointAuthMethod === null) return "no-secret-auth";
  return Object.freeze({
    issuer: expectedIssuer,
    authorizationEndpoint: doc.authorization_endpoint,
    tokenEndpoint: doc.token_endpoint,
    jwksUri: doc.jwks_uri,
    idTokenAlgorithms: Object.freeze(idTokenAlgorithms),
    tokenEndpointAuthMethod,
    offlineAccess: stringList(doc.scopes_supported)?.includes("offline_access") ?? false,
  });
}

export const OIDC_DISCOVERY_PROBLEMS: Readonly<Record<OidcDiscoveryProblem, string>> = {
  "issuer-mismatch":
    "The provider's discovery document names a different issuer. Enter the issuer exactly as the provider states it, including any trailing slash.",
  endpoints:
    "The provider's discovery document must list https authorization, token and JWKS endpoints.",
  "no-code-flow": "The provider doesn't offer the authorization code flow.",
  "no-pkce": "The provider doesn't offer S256 PKCE.",
  "no-asymmetric-signing":
    "The provider must sign ID tokens with an asymmetric algorithm (RS256, ES256, EdDSA…).",
  "no-secret-auth":
    "The provider must accept a client secret at its token endpoint (client_secret_basic or client_secret_post).",
};
