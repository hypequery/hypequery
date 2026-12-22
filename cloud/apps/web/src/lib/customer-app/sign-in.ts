import { eq } from "drizzle-orm";

import { db } from "@/db";
import { mcpOAuthClient } from "@/db/schema";
import { isConnectorResource } from "@/lib/connector/oauth";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { CUSTOMER_OAUTH_PATHS } from "@/lib/endpoints/customer-paths";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import {
  TenantMcpSignInLimitError,
  createTenantMcpAppAuthorization,
} from "@/lib/tenant-mcp/authorization-store";
import { readTenantSignIn } from "@/lib/tenant-mcp/oidc-client-store";
import { isPkceS256Challenge } from "@/lib/secrets/pkce";
import { resolveListedCompany } from "./discovery";

/**
 * A customer of a company on hypequery connects the hypequery app.
 * The MCP client's authorization request reached the app's own authorization
 * server (Better Auth's, for `/mcp`); the customer said they are a customer,
 * not a team member, and chose a company. This hands the request to that
 * company's tenant sign-in on its customer origin, which signs them
 * in with the company's identity provider and returns a code that only the
 * app's token endpoint redeems. The grant it becomes is bound to the
 * company's project, the customer's tenant, their subject and their
 * permission set, exactly as the customer origin's own are.
 */

const MAX_STATE_LENGTH = 1_024;

/** What the MCP client asked for, checked as Better Auth's authorize endpoint checks it. */
export type AppOAuthRequest = {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly clientState: string | null;
  readonly codeChallenge: string;
};

type RegisteredClient = {
  readonly name: string | null;
  readonly disabled: boolean | null;
  readonly redirectUris: readonly string[];
  readonly grantTypes: readonly string[] | null;
  readonly responseTypes: readonly string[] | null;
};

async function findClient(clientId: string): Promise<RegisteredClient | null> {
  const [row] = await db
    .select({
      name: mcpOAuthClient.name,
      disabled: mcpOAuthClient.disabled,
      redirectUris: mcpOAuthClient.redirectUris,
      grantTypes: mcpOAuthClient.grantTypes,
      responseTypes: mcpOAuthClient.responseTypes,
    })
    .from(mcpOAuthClient)
    .where(eq(mcpOAuthClient.clientId, clientId))
    .limit(1);
  return row ?? null;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** An `http` loopback redirect URI with its port removed; null for any other URI. */
function withoutLoopbackPort(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) return null;
  url.port = "";
  return url.toString();
}

/**
 * Whether a requested redirect URI is one the client registered, as Better
 * Auth's authorize endpoint decides it (its matcher isn't exported): exactly,
 * except that a native client's `http` loopback redirect may use any port
 * (RFC 8252 §7.3), because it listens on whichever one is free. Nothing else
 * may differ, and `https` and non-loopback hosts are always exact. Without
 * this a client Better Auth accepted would be refused here, for customers only.
 */
export function isRegisteredRedirectUri(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let url: URL;
  try {
    url = new URL(requested);
  } catch {
    return false;
  }
  if (requested.includes("#") || url.username || url.password) return false;
  const portless = withoutLoopbackPort(requested);
  return portless !== null && registered.some((uri) => withoutLoopbackPort(uri) === portless);
}

/**
 * The OAuth request a customer is completing, or null when it isn't a valid
 * one for the app's `/mcp`. The query's signature is Better Auth's own and
 * isn't checked here; everything it protects is checked again instead: the
 * client is registered and enabled, the redirect URI is one it registered
 * (exactly, but for a loopback port), PKCE is S256, and the resource is the
 * app's `/mcp`.
 */
export async function readAppOAuthRequest(
  oauthQuery: string,
  dependencies: { readonly findClient?: typeof findClient } = {},
): Promise<AppOAuthRequest | null> {
  const issuer = oauthIssuer();
  if (!issuer || oauthQuery.length > 16_384) return null;
  const query = new URLSearchParams(oauthQuery);
  const clientId = query.get("client_id");
  const redirectUri = query.get("redirect_uri");
  const state = query.get("state");
  const challenge = query.get("code_challenge");
  if (
    !clientId ||
    clientId.length > 2_048 ||
    !redirectUri ||
    query.get("response_type") !== "code" ||
    !isConnectorResource(query.get("resource"), issuer) ||
    query.get("code_challenge_method") !== "S256" ||
    !isPkceS256Challenge(challenge) ||
    (state !== null && state.length > MAX_STATE_LENGTH)
  ) {
    return null;
  }
  const client = await (dependencies.findClient ?? findClient)(clientId);
  if (
    !client ||
    client.disabled === true ||
    !isRegisteredRedirectUri(client.redirectUris, redirectUri) ||
    (client.grantTypes && !client.grantTypes.includes("authorization_code")) ||
    (client.responseTypes && !client.responseTypes.includes("code"))
  ) {
    return null;
  }
  return {
    clientId,
    clientName: client.name?.trim() || "MCP client",
    redirectUri,
    clientState: state,
    codeChallenge: challenge,
  };
}

export type AppSignInStart =
  | { readonly ok: true; readonly redirectTo: string; readonly company: string }
  | { readonly ok: false; readonly reason: "invalid-request" | "unavailable" | "busy" };

/**
 * Starts the chosen company's tenant sign-in for this request. A company that
 * isn't (or is no longer) listed, or whose sign-in was removed, is
 * "unavailable", the same answer as one that never existed.
 */
export async function startAppCustomerSignIn(
  input: { readonly oauthQuery: string; readonly company: string },
  dependencies: {
    readonly readRequest?: typeof readAppOAuthRequest;
    readonly resolveCompany?: typeof resolveListedCompany;
    readonly readSignIn?: typeof readTenantSignIn;
    readonly createAuthorization?: typeof createTenantMcpAppAuthorization;
  } = {},
): Promise<AppSignInStart> {
  const request = await (dependencies.readRequest ?? readAppOAuthRequest)(input.oauthQuery);
  if (!request) return { ok: false, reason: "invalid-request" };
  const company = await (dependencies.resolveCompany ?? resolveListedCompany)(input.company);
  if (!company) return { ok: false, reason: "unavailable" };
  const signIn = await (dependencies.readSignIn ?? readTenantSignIn)(
    projectProtocolTarget(company.protocolName),
  );
  if (!signIn || signIn.projectId !== company.projectId) {
    return { ok: false, reason: "unavailable" };
  }
  let created;
  try {
    created = await (dependencies.createAuthorization ?? createTenantMcpAppAuthorization)(
      company.projectId,
      request,
    );
  } catch (error) {
    if (error instanceof TenantMcpSignInLimitError) return { ok: false, reason: "busy" };
    throw error;
  }
  const handoff = new URL(
    CUSTOMER_OAUTH_PATHS.handoff,
    customerEndpointOrigin(company.endpointSlug),
  );
  handoff.searchParams.set("request", created.requestId);
  handoff.searchParams.set("handoff", created.handoffToken);
  return { ok: true, redirectTo: handoff.toString(), company: company.displayName };
}
