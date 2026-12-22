import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";

/**
 * RFC 9728 metadata for the MCP endpoint as an OAuth protected resource.
 *
 * MCP clients look here to learn how to authenticate before they have a token.
 * Publishing it is what turns a 401 into something a client can act on instead
 * of a dead end.
 *
 * `authorization_servers` names the app's own OAuth authorization server,
 *so an MCP client can register, send the user to approve the
 * connection, and receive a token without being configured by hand. A runtime
 * key minted in the app UI still works as a bearer token.
 */
export interface ProtectedResourceMetadata {
  readonly resource: string;
  readonly authorization_servers?: readonly string[];
  readonly scopes_supported: readonly string[];
  readonly bearer_methods_supported: readonly string[];
  readonly resource_documentation?: string;
}

/** The canonical resource identifier, built from configuration not the Host header. */
export function mcpResourceIdentifier(
  pathname: string,
  canonicalOrigin = process.env.BETTER_AUTH_URL,
): string | undefined {
  if (!canonicalOrigin) return undefined;
  try {
    return new URL(pathname, new URL(canonicalOrigin).origin).toString();
  } catch {
    return undefined;
  }
}

/** The segment RFC 9728 section 3.1 inserts ahead of a resource's own path. */
export const PROTECTED_RESOURCE_PREFIX = "/.well-known/oauth-protected-resource";

/**
 * Where a client finds the metadata for a resource, per RFC 9728 section 3.1:
 * the well-known segment is inserted before the resource's path, not appended.
 */
export function protectedResourceMetadataPath(resourcePathname: string): string {
  return `${PROTECTED_RESOURCE_PREFIX}${resourcePathname}`;
}

export function buildProtectedResourceMetadata(
  resource: string,
  documentation?: string,
  authorizationServer?: string,
  scopes: readonly string[] = [MCP_REQUIRED_SCOPE],
): ProtectedResourceMetadata {
  return Object.freeze({
    resource,
    ...(authorizationServer === undefined
      ? {}
      : { authorization_servers: Object.freeze([authorizationServer]) }),
    scopes_supported: Object.freeze([...scopes]),
    bearer_methods_supported: Object.freeze(["header"]),
    ...(documentation === undefined ? {} : { resource_documentation: documentation }),
  });
}

export type BearerChallengeError = "invalid_token" | "insufficient_scope";

/**
 * The `WWW-Authenticate` value a refusal carries.
 *
 * The `resource_metadata` parameter is the whole point: it tells a client that
 * received a 401 where to go to find out how to authenticate, which is how an
 * MCP client bootstraps without being configured by hand.
 */
export function bearerChallenge(
  metadataUrl: string | undefined,
  error?: BearerChallengeError,
  description?: string,
): string {
  const parameters = [
    ...(error === undefined ? [] : [`error="${error}"`]),
    ...(description === undefined ? [] : [`error_description="${escapeQuoted(description)}"`]),
    ...(metadataUrl === undefined ? [] : [`resource_metadata="${escapeQuoted(metadataUrl)}"`]),
  ];
  return parameters.length === 0 ? "Bearer" : `Bearer ${parameters.join(", ")}`;
}

/** Keeps a value from breaking out of the quoted-string it is placed in. */
function escapeQuoted(value: string): string {
  return value.replace(/[\\"]/g, "\\$&");
}
