import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import { CUSTOMER_OAUTH_PATHS } from "@/lib/endpoints/customer-paths";
import { TENANT_MCP_AUTH_METHODS } from "./client-registration";

/**
 * RFC 8414 metadata for the tenant authorization server on a customer origin.
 *The issuer is the origin itself, so a client finds this at
 * `/.well-known/oauth-authorization-server` with no path to insert.
 */
export function tenantAuthorizationServerMetadata(origin: string) {
  return Object.freeze({
    issuer: origin,
    authorization_endpoint: `${origin}${CUSTOMER_OAUTH_PATHS.authorize}`,
    token_endpoint: `${origin}${CUSTOMER_OAUTH_PATHS.token}`,
    registration_endpoint: `${origin}${CUSTOMER_OAUTH_PATHS.register}`,
    revocation_endpoint: `${origin}${CUSTOMER_OAUTH_PATHS.revoke}`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [...TENANT_MCP_AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...TENANT_MCP_AUTH_METHODS],
    scopes_supported: [MCP_REQUIRED_SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
}
