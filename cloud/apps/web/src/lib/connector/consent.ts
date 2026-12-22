import { auth } from "@/auth";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { connectorScopesFrom, isConnectorResource } from "./oauth";
import type { ConnectorScope } from "./tools";

export type ConnectorConsentContext = {
  readonly userId: string;
  readonly clientId: string;
  readonly issuer: string;
  /** Which of the connector's identifiers the client asked for. */
  readonly resource: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly role: string;
  /** The connector scopes the client asked for; approval grants exactly these. */
  readonly scopes: readonly ConnectorScope[];
};

export type ConnectorConsentRefusal = { readonly status: number; readonly error: string };

/** True when an OAuth query is for the connector, not a per-target MCP endpoint. */
export function isConnectorConsent(oauthQuery: string): boolean {
  const issuer = oauthIssuer();
  return (
    issuer !== undefined &&
    isConnectorResource(new URLSearchParams(oauthQuery).get("resource"), issuer)
  );
}

/**
 * Who may approve a connector client: any signed-in member of their active
 * organisation (decision 0019 §3). The grant carries only the scopes the client
 * asked for, and every call is still limited by the member's own role.
 */
export async function resolveConnectorConsentContext(
  request: Request,
  oauthQuery: string,
): Promise<ConnectorConsentContext | ConnectorConsentRefusal> {
  if (!isSameOriginRequest(request)) return { status: 403, error: "Invalid request origin." };
  return connectorConsentFor(request.headers, oauthQuery);
}

/** The same decision for the consent page, which renders before any POST. */
export async function connectorConsentFor(
  headers: Headers,
  oauthQuery: string,
): Promise<ConnectorConsentContext | ConnectorConsentRefusal> {
  const session = await auth.api.getSession({ headers });
  if (!session?.user) return { status: 401, error: "Sign in to approve this connection." };
  const query = new URLSearchParams(oauthQuery);
  const clientId = query.get("client_id");
  const issuer = oauthIssuer();
  if (!issuer) return { status: 500, error: "Authorization is unavailable." };
  if (
    !clientId ||
    query.get("response_type") !== "code" ||
    !isConnectorResource(query.get("resource"), issuer)
  ) {
    return { status: 400, error: "Invalid OAuth request." };
  }
  const scopes = connectorScopesFrom(query.get("scope"));
  if (scopes.length === 0) {
    return { status: 400, error: "The client asked for no hypequery access." };
  }
  const context = await getOrganizationContext(headers);
  if (!context) return { status: 403, error: "Choose an organisation, then connect again." };
  return {
    userId: session.user.id,
    clientId,
    issuer,
    resource: new URL(query.get("resource")!).toString(),
    organizationId: context.organization.id,
    organizationName: context.organization.name,
    role: context.membership.role,
    scopes,
  };
}
