import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { withoutCookie } from "@/lib/http/without-cookie";
import { endUserOutcome, type McpPrincipalContext } from "@/lib/mcp/authorization";
import { handleMcpGatewayRequest } from "@/lib/mcp/gateway";
import { createTargetDataExecutor } from "@/lib/mcp/target-executor";
import { rpcError, tokenVerificationUnavailable } from "@/lib/mcp/http-boundary";
import { TokenVerificationUnavailableError } from "@/lib/mcp-oauth/introspection";
import { bearerChallenge, protectedResourceMetadataPath } from "@/lib/endpoints/protected-resource";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import type { OperationActor } from "@/lib/operations/define";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { withFeedbackTool } from "@/lib/mcp/feedback-tool";
import { createCustomerConnectorExecutor } from "./customer";
import { connectorDraftTools } from "./draft-runner";
import { createConnectorExecutor } from "./executor";
import { CONNECTOR_INSTRUCTIONS } from "./instructions";
import { APP_CUSTOMER_DESCRIPTION, serverInfo } from "../endpoints/app-listing";
import { CONNECTOR_PATH, connectorOriginFor, connectorResourceFor } from "../endpoints/app-origin";
import { authenticateConnectorToken } from "./oauth";
import { CONNECTOR_SCOPES, type ConnectorScope } from "./tools";

type Authenticated =
  | {
      readonly kind: "member";
      readonly actor: OperationActor;
      readonly scopes: readonly ConnectorScope[];
    }
  /**
   * A customer of a company on hypequery, signed in through the app:
   * one project and one tenant, both from the grant.
   */
  | {
      readonly kind: "customer";
      readonly principal: McpPrincipalContext;
      readonly target: ProtocolDeploymentReleaseTarget;
    };

/** A customer's `hqmcu_` token from the app's sign-in, as its end-user principal. */
async function authenticateCustomer(token: string): Promise<Authenticated | null> {
  const { authenticateAppTenantMcpToken } = await import("@/lib/tenant-mcp/authenticate");
  const authentication = await authenticateAppTenantMcpToken(token);
  if (!authentication.ok) return null;
  const outcome = endUserOutcome(authentication);
  if (!outcome.ok) return null;
  return { kind: "customer", principal: outcome.context, target: authentication.target };
}

/**
 * Who is calling the member connector. Only a bearer token: the connector is
 * for MCP clients, and a cookie would let any page a member visits call it.
 *
 * An OAuth token issued for this resource carries the scopes the member
 * approved. A Better Auth session token still works, with every
 * scope, for first-party tools that already hold one.
 */
async function authenticate(request: Request): Promise<Authenticated | null> {
  const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  if (token.startsWith("hqmcu_")) return authenticateCustomer(token);
  if (token.startsWith("hqmcp_")) {
    // A token is for the connector on the origin it was issued for.
    const issuer = oauthIssuer();
    if (!issuer) return null;
    const caller = await authenticateConnectorToken(token, {
      audience: connectorResourceFor(request, issuer),
    });
    return caller ? { kind: "member", ...caller } : null;
  }
  const context = await getOrganizationRequestContext(withoutCookie(request));
  if (!context) return null;
  return {
    kind: "member",
    actor: {
      userId: context.session.user.id,
      organizationId: context.organization.id,
      organizationSlug: context.organization.slug,
      role: context.membership.role,
      via: "bearer",
    },
    scopes: CONNECTOR_SCOPES,
  };
}

/** Tells a client with no usable token where to learn how to get one (RFC 9728). */
function challenge(request: Request): HeadersInit {
  const issuer = oauthIssuer();
  const origin = issuer ? connectorOriginFor(request, issuer) : new URL(request.url).origin;
  const metadata = new URL(protectedResourceMetadataPath(CONNECTOR_PATH), origin).toString();
  const presented = request.headers.has("authorization");
  return { "WWW-Authenticate": bearerChallenge(metadata, presented ? "invalid_token" : undefined) };
}

/** `/mcp` on the app origin: the hypequery Claude app's member connector. */
export async function handleConnectorRequest(request: Request): Promise<Response> {
  let caller;
  try {
    caller = await authenticate(request);
  } catch (error) {
    if (!(error instanceof TokenVerificationUnavailableError)) throw error;
    return tokenVerificationUnavailable();
  }
  if (!caller) {
    return rpcError(401, -32600, "Sign in to hypequery to connect.", challenge(request));
  }
  if (caller.kind === "customer") return handleCustomerRequest(request, caller);
  return handleMcpGatewayRequest(request, {
    serverInfo: serverInfo(oauthIssuer()),
    instructions: CONNECTOR_INSTRUCTIONS,
    prompts: true,
    createExecutor: ({ signal }) =>
      createConnectorExecutor({
        request,
        actor: caller.actor,
        scopes: caller.scopes,
        signal,
        drafts: connectorDraftTools(),
      }),
  });
}

/**
 * A customer on the app's `/mcp`: their project's data tools, as the
 * customer origin serves them, and nothing a member gets. Server
 * instructions are the data endpoints', which describe only those tools.
 */
async function handleCustomerRequest(
  request: Request,
  caller: Extract<Authenticated, { kind: "customer" }>,
): Promise<Response> {
  return handleMcpGatewayRequest(request, {
    // What a customer can do here, not the member's management tools.
    serverInfo: serverInfo(oauthIssuer(), { description: APP_CUSTOMER_DESCRIPTION }),
    principal: caller.principal,
    // Customers report problems through hypequery_feedback (decision
    // 0019 §13), bound to their grant's project and tenant.
    createExecutor: async ({ signal }) =>
      withFeedbackTool(
        createCustomerConnectorExecutor({
          target: caller.target,
          principal: caller.principal,
          signal,
          data: await createTargetDataExecutor({
            request,
            target: caller.target,
            snapshot: await readActiveDeploymentContract(caller.target),
            principal: caller.principal,
            signal,
          }),
        }),
        { principal: caller.principal, surface: "connector", request },
      ),
  });
}
