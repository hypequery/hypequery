import { eq } from "drizzle-orm";

import { db } from "@/db";
import { mcpOAuthClient, projects } from "@/db/schema";
import { isConnectorResource } from "@/lib/connector/oauth";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { introspectInProcess } from "@/lib/mcp-oauth/introspection";
import { MCP_RESOURCE_CLIENT_ID } from "@/lib/mcp-oauth/provider-resource";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import type { TenantOAuthContext } from "@/lib/tenant-mcp/authorize-handlers";
import { presentedClient, type PresentedClient } from "@/lib/tenant-mcp/client-registration";
import { oauthError, oauthJson } from "@/lib/tenant-mcp/http";
import { readTenantSignIn } from "@/lib/tenant-mcp/oidc-client-store";
import {
  exchangeTenantMcpGrant,
  readTenantTokenForm,
  revokeTenantMcpToken,
  type TenantTokenEndpoint,
} from "@/lib/tenant-mcp/token-handlers";
import { isTenantMcpSecret } from "@/lib/tenant-mcp/tokens";

/**
 * The hypequery app's token endpoint (`/api/auth/oauth2/token`, Better
 * Auth's) also redeems the codes and refresh tokens of customers' sign-ins.
 * Those are tenant sign-in secrets (`hqmcc_`, `hqmcr_`), which Better Auth
 * never issues, so the prefix alone says who handles a request. Everything
 * after that is the customer origin's own token logic, for grants of the
 * `app` audience only.
 */

/** The scope a customer's tokens carry: the data tools, nothing else. */
export const CUSTOMER_APP_TOKEN_SCOPE = "data:read";

/** Whether a token request is for a customer's sign-in rather than a member's. */
export function isCustomerTokenRequest(form: URLSearchParams): boolean {
  switch (form.get("grant_type")) {
    case "authorization_code":
      return isTenantMcpSecret("code", form.get("code") ?? "");
    case "refresh_token":
      return isTenantMcpSecret("refresh", form.get("refresh_token") ?? "");
    default:
      return false;
  }
}

/** Whether a revocation names a customer's token rather than a member's. */
export function isCustomerRevocation(form: URLSearchParams): boolean {
  const token = form.get("token") ?? "";
  return isTenantMcpSecret("access", token) || isTenantMcpSecret("refresh", token);
}

/** The tenant sign-in context of the project a customer grant is bound to. */
async function contextFor(projectId: string): Promise<TenantOAuthContext | null> {
  const [project] = await db
    .select({ protocolName: projects.protocolName, endpointSlug: projects.endpointSlug })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return null;
  const target = projectProtocolTarget(project.protocolName);
  const signIn = await readTenantSignIn(target);
  if (!signIn || signIn.projectId !== projectId) return null;
  return { origin: customerEndpointOrigin(project.endpointSlug), target, signIn };
}

const APP_ENDPOINT: TenantTokenEndpoint = {
  scope: { audience: "app" },
  contextFor,
  tokenScope: CUSTOMER_APP_TOKEN_SCOPE,
};

/**
 * Authenticates the app's MCP client as Better Auth would: a public client
 * presents no secret; a confidential one's secret is checked by Better Auth
 * itself, through its introspection endpoint, so its storage stays its own.
 */
export async function authenticateAppClient(
  client: PresentedClient,
  dependencies: {
    readonly findClient?: (
      clientId: string,
    ) => Promise<{ disabled: boolean | null; tokenEndpointAuthMethod: string | null } | null>;
    readonly verifySecret?: (client: PresentedClient) => Promise<boolean>;
  } = {},
): Promise<boolean> {
  if (!client.clientId) return false;
  const registered = await (dependencies.findClient ?? findAppClient)(client.clientId);
  if (!registered || registered.disabled === true) return false;
  const method = registered.tokenEndpointAuthMethod ?? "client_secret_basic";
  if (method === "none") return client.method === "none";
  if (client.method !== method || !client.clientSecret) return false;
  // The resource server's own client introspects for the connector; never this path.
  if (client.clientId === MCP_RESOURCE_CLIENT_ID) return false;
  return (dependencies.verifySecret ?? verifyWithBetterAuth)(client);
}

async function findAppClient(clientId: string) {
  const [row] = await db
    .select({
      disabled: mcpOAuthClient.disabled,
      tokenEndpointAuthMethod: mcpOAuthClient.tokenEndpointAuthMethod,
    })
    .from(mcpOAuthClient)
    .where(eq(mcpOAuthClient.clientId, clientId))
    .limit(1);
  return row ?? null;
}

async function verifyWithBetterAuth(client: PresentedClient): Promise<boolean> {
  const body: Record<string, string> = {
    token: "hqmcu_not-a-token",
    token_type_hint: "access_token",
  };
  const headers: Record<string, string> = {};
  if (client.method === "client_secret_basic") {
    const encode = (value: string) => encodeURIComponent(value);
    headers.authorization = `Basic ${Buffer.from(
      `${encode(client.clientId!)}:${encode(client.clientSecret!)}`,
    ).toString("base64")}`;
  } else {
    body.client_id = client.clientId!;
    body.client_secret = client.clientSecret!;
  }
  // In-process, past the HTTP rate limiter that every caller's introspection
  // shared. The secret is checked only after a valid code or refresh token, so
  // it can't be guessed without one.
  const response = await introspectInProcess(body, headers);
  return response.ok;
}

/** POST /api/auth/oauth2/token, for a customer's code or refresh token. */
export async function handleAppCustomerToken(request: Request, form: URLSearchParams) {
  const issuer = oauthIssuer();
  if (!issuer) return oauthError("temporarily_unavailable", "Authorization is unavailable.");
  const client = presentedClient(request, form);
  if (!client?.clientId) return oauthError("invalid_client", "Identify the client.");
  const resource = form.get("resource");
  if (resource !== null && !isConnectorResource(resource, issuer)) {
    return oauthError("invalid_target", "Customer tokens are only issued for the app's /mcp.");
  }
  return exchangeTenantMcpGrant(APP_ENDPOINT, form, client.clientId, () =>
    authenticateAppClient(client),
  );
}

/** POST /api/auth/oauth2/revoke, for a customer's token (RFC 7009): always 200. */
export async function handleAppCustomerRevoke(request: Request, form: URLSearchParams) {
  const client = presentedClient(request, form);
  if (!client?.clientId) return oauthError("invalid_client", "Identify the client.");
  await revokeTenantMcpToken({ audience: "app" }, form, client, () =>
    authenticateAppClient(client),
  );
  return oauthJson({});
}

/** The form of a token or revocation request, read from a copy so Better Auth can still read it. */
export function readCustomerTokenForm(request: Request) {
  return readTenantTokenForm(request.clone());
}
