import { and, eq, isNull } from "drizzle-orm";

import { db } from "@/db";
import { connectorGrant, member, organization } from "@/db/schema";
import {
  introspectInProcess,
  TokenVerificationUnavailableError,
} from "@/lib/mcp-oauth/introspection";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import {
  MCP_RESOURCE_CLIENT_ID,
  ensureMcpOAuthResource,
  mcpResourceClientSecret,
  registerProtectedResource,
} from "@/lib/mcp-oauth/provider-resource";
import type { OperationActor } from "@/lib/operations/define";
import { CONNECTOR_PATH, connectorResource, connectorResources } from "../endpoints/app-origin";
import { CONNECTOR_SCOPES, type ConnectorScope } from "./tools";

export { CONNECTOR_PATH, connectorResource };

/** Every scope a client may request for the connector, plus refresh tokens. */
export const CONNECTOR_OAUTH_SCOPES = [...CONNECTOR_SCOPES, "offline_access"] as const;

/**
 * True when an OAuth `resource` parameter names the connector, exactly, on
 * one of the origins that serve it (the app origin, and the app origin
 * when configured).
 */
export function isConnectorResource(resource: string | null | undefined, issuer: string): boolean {
  if (!resource) return false;
  try {
    const url = new URL(resource);
    return (
      connectorResources(issuer).includes(url.toString()) &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** The connector scopes among a space-separated OAuth `scope` value. */
export function connectorScopesFrom(scope: string | null | undefined): ConnectorScope[] {
  const requested = new Set((scope ?? "").split(/\s+/).filter(Boolean));
  return CONNECTOR_SCOPES.filter((name) => requested.has(name));
}

/** Registers one of the connector's resource identifiers with the authorization server. */
export async function ensureConnectorOAuthResource(resource: string): Promise<void> {
  await registerProtectedResource({
    identifier: resource,
    name: "hypequery connector",
    allowedScopes: CONNECTOR_OAUTH_SCOPES,
  });
}

/**
 * Registers whichever resource an OAuth request names before Better Auth sees
 * it: the connector, or a per-target MCP endpoint. False for anything else.
 */
export async function ensureOAuthResource(resource: string): Promise<boolean> {
  const issuer = oauthIssuer();
  if (issuer && isConnectorResource(resource, issuer)) {
    await ensureConnectorOAuthResource(new URL(resource).toString());
    return true;
  }
  return ensureMcpOAuthResource(resource);
}

/** Records a member's approval. Re-approving replaces the scopes and lifts a revocation. */
export async function approveConnectorGrant(grant: {
  readonly userId: string;
  readonly clientId: string;
  readonly organizationId: string;
  readonly scopes: readonly ConnectorScope[];
}): Promise<void> {
  const now = new Date();
  await db
    .insert(connectorGrant)
    .values({
      userId: grant.userId,
      clientId: grant.clientId,
      organizationId: grant.organizationId,
      scopes: [...grant.scopes],
      tenants: [],
    })
    .onConflictDoUpdate({
      target: [connectorGrant.userId, connectorGrant.clientId],
      set: {
        organizationId: grant.organizationId,
        scopes: [...grant.scopes],
        tenants: [],
        revokedAt: null,
        updatedAt: now,
      },
    });
}

export async function revokeConnectorGrant(userId: string, clientId: string): Promise<void> {
  await db
    .update(connectorGrant)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(connectorGrant.userId, userId),
        eq(connectorGrant.clientId, clientId),
        isNull(connectorGrant.revokedAt),
      ),
    );
}

/** The grant and the approver's current role, only while both are live. */
async function liveGrant(userId: string, clientId: string) {
  const rows = await db
    .select({
      id: connectorGrant.id,
      organizationId: connectorGrant.organizationId,
      organizationSlug: organization.slug,
      scopes: connectorGrant.scopes,
      role: member.role,
    })
    .from(connectorGrant)
    .innerJoin(organization, eq(organization.id, connectorGrant.organizationId))
    .innerJoin(
      member,
      and(eq(member.organizationId, connectorGrant.organizationId), eq(member.userId, userId)),
    )
    .where(
      and(
        eq(connectorGrant.userId, userId),
        eq(connectorGrant.clientId, clientId),
        isNull(connectorGrant.revokedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

type Introspection = (token: string) => Promise<Record<string, unknown> | null>;

async function introspect(token: string): Promise<Record<string, unknown> | null> {
  const response = await introspectInProcess({
    token,
    client_id: MCP_RESOURCE_CLIENT_ID,
    client_secret: mcpResourceClientSecret(),
  });
  if (!response.ok) {
    // Better Auth answered with an OAuth error, which is about the app's own
    // resource client (`invalid_client`) or the request, never the caller's
    // token: an unknown or expired token is a 200 with `active: false`. So
    // the token can't be judged, and is not refused as invalid.
    console.warn("Connector token introspection was refused.", {
      code: "HQ_CLOUD_CONNECTOR_INTROSPECTION_REFUSED",
      status: response.status,
      ...(await oauthErrorOf(response)),
    });
    throw new TokenVerificationUnavailableError(response.status);
  }
  const details: unknown = await response.json();
  return details && typeof details === "object" ? (details as Record<string, unknown>) : null;
}

/** The OAuth `error` and its description from a refusal, when the body carries them. */
async function oauthErrorOf(response: Response): Promise<Record<string, string>> {
  try {
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") return {};
    const { error, error_description: description } = body as Record<string, unknown>;
    return {
      ...(typeof error === "string" ? { error: error.slice(0, 80) } : {}),
      ...(typeof description === "string" ? { description: description.slice(0, 120) } : {}),
    };
  } catch {
    return {};
  }
}

export type ConnectorCaller = {
  readonly actor: OperationActor;
  readonly scopes: readonly ConnectorScope[];
};

/**
 * Verifies an OAuth access token issued for the connector: active, for exactly
 * this resource, from a client whose grant is live, for a member still in the
 * organisation. Scopes are those both the token and the grant carry. Fails
 * closed on any doubt: null for a token that is refused, and
 * `TokenVerificationUnavailableError` when the app can't check it right now.
 *
 * `audience` is the connector's identifier on the origin the token was
 * presented to; a token issued for the other origin is refused.
 * Without one, the canonical identifier.
 */
export async function authenticateConnectorToken(
  token: string,
  dependencies: {
    readonly introspect?: Introspection;
    readonly liveGrant?: typeof liveGrant;
    readonly audience?: string;
  } = {},
): Promise<ConnectorCaller | null> {
  if (!token.startsWith("hqmcp_") || token.length > 512) return null;
  // Every refusal here is a bare 401 to the caller, so say why in the server
  // log. Never the token; only which check failed and the non-secret values
  // it compared.
  const refuse = (reason: string, detail: Record<string, unknown> = {}): null => {
    console.warn("Connector token refused.", {
      code: "HQ_CLOUD_CONNECTOR_TOKEN_REFUSED",
      reason,
      ...detail,
    });
    return null;
  };
  try {
    const issuer = oauthIssuer();
    if (!issuer) return refuse("no-issuer");
    const audience = dependencies.audience ?? connectorResource(issuer);
    if (!isConnectorResource(audience, issuer))
      return refuse("audience-not-connector", { audience });
    const details = await (dependencies.introspect ?? introspect)(token);
    if (!details) throw new TokenVerificationUnavailableError(null);
    if (details.active !== true) return refuse("token-inactive");
    if (details.aud !== audience) {
      return refuse("audience-mismatch", { expected: audience, actual: details.aud });
    }
    const userId = typeof details.sub === "string" ? details.sub : null;
    const clientId = typeof details.client_id === "string" ? details.client_id : null;
    if (!userId || !clientId) return refuse("missing-subject-or-client", { clientId });
    const grant = await (dependencies.liveGrant ?? liveGrant)(userId, clientId);
    if (!grant) return refuse("no-live-grant", { clientId });
    const tokenScopes = new Set(
      connectorScopesFrom(typeof details.scope === "string" ? details.scope : ""),
    );
    const scopes = CONNECTOR_SCOPES.filter(
      (scope) => tokenScopes.has(scope) && grant.scopes.includes(scope),
    );
    return {
      actor: {
        userId,
        organizationId: grant.organizationId,
        organizationSlug: grant.organizationSlug,
        role: grant.role,
        via: "oauth",
        connectorGrant: { id: grant.id },
      },
      scopes,
    };
  } catch (error) {
    // Introspection or the grant lookup failed: the app can't tell whether the
    // token is good, which is not the token's fault. Thrown, so the route
    // answers 503 and the client keeps its token instead of signing out.
    refuse(
      error instanceof TokenVerificationUnavailableError ? "introspection-failed" : "error",
      error instanceof Error ? { name: error.name, message: error.message } : {},
    );
    throw error instanceof TokenVerificationUnavailableError
      ? error
      : new TokenVerificationUnavailableError(null);
  }
}
