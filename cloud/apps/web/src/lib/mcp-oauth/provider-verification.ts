import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { z } from "zod";
import type { AuthenticatedGatewayCredential } from "@/lib/gateway-credentials/store";
import { mcpResourceIdentifier } from "@/lib/endpoints/protected-resource";
import { introspectInProcess, TokenVerificationUnavailableError } from "./introspection";
import { oauthIssuer } from "./metadata";
import { resolveMcpResource } from "./resource";
import { MCP_RESOURCE_CLIENT_ID, mcpResourceClientSecret } from "./provider-resource";
import { TENANT_ID } from "@/lib/id-patterns";

const permission = z.string().regex(/^[A-Za-z0-9*._:-]{1,80}$/);
const grantSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().min(1).max(128),
  projectId: z.string().uuid(),
  roles: z.array(permission).max(32),
  scopes: z.array(permission).max(33),
  // Empty: approved for internal data only.
  tenants: z.array(z.string().regex(TENANT_ID)).max(32),
});

/**
 * Verify provider-owned token state and the live app grant before MCP
 * execution: null for a refused token; `TokenVerificationUnavailableError`
 * when it can't be checked right now.
 */
export async function authenticateMcpOAuthAccessToken(
  token: string,
  target: ProtocolDeploymentReleaseTarget,
  requestedResource?: string,
): Promise<AuthenticatedGatewayCredential | null> {
  if (!token.startsWith("hqmcp_") || token.length > 512) return null;
  const resource = requestedResource ?? mcpResourceIdentifier(`/api/gateway/${target.project}/mcp`);
  if (!resource) return null;

  try {
    const issuer = oauthIssuer();
    if (!issuer) return null;
    const resolved = await resolveMcpResource(resource, issuer);
    // Exact: the token's resource names this project, and the app's one target token.
    if (
      !resolved ||
      resolved.target.project !== target.project ||
      resolved.target.environment !== target.environment
    )
      return null;
    const response = await introspectInProcess({
      token,
      client_id: MCP_RESOURCE_CLIENT_ID,
      client_secret: mcpResourceClientSecret(),
    });
    // An OAuth error is about the app's resource client, never the token (an
    // unknown or expired token is a 200 with `active: false`).
    if (!response.ok) throw new TokenVerificationUnavailableError(response.status);
    const details: unknown = await response.json();
    if (!details || typeof details !== "object") return null;
    const record = details as Record<string, unknown>;
    if (record.active !== true || record.aud !== resolved.resource) return null;
    const grant = grantSchema.safeParse(record.cloud_grant);
    if (!grant.success || !grant.data.scopes.includes("mcp:invoke")) return null;
    return {
      credentialId: grant.data.id,
      projectId: grant.data.projectId,
      kind: "oauth",
      userId: grant.data.userId,
      roles: grant.data.roles,
      scopes: grant.data.scopes,
      tenantAuthority:
        grant.data.tenants.length === 0
          ? { kind: "internal" }
          : { kind: "bound", tenants: grant.data.tenants },
    };
  } catch (error) {
    // The provider or the authorisation store is unavailable: fail closed, but
    // as "can't check now" (503), not as an invalid token the client discards.
    throw error instanceof TokenVerificationUnavailableError
      ? error
      : new TokenVerificationUnavailableError(null);
  }
}
