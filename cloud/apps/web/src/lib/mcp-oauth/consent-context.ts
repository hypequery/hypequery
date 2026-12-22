import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { auth } from "@/auth";
import { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { canApproveMcpConnection } from "./consent-policy";
import { oauthIssuer } from "./metadata";
import { resolveMcpResource } from "./resource";

export type ConsentContext = {
  readonly userId: string;
  readonly clientId: string;
  readonly issuer: string;
  readonly resource: string;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly projectId: string;
};

export type ConsentRefusal = { readonly status: number; readonly error: string };

/**
 * Who may act on an MCP consent, and for which project: a same-origin
 * request from a signed-in member allowed to approve MCP connections to the
 * target the OAuth query's `resource` names. The approval itself and the
 * tenant picker that feeds it are gated identically.
 */
export async function resolveConsentContext(
  request: Request,
  oauthQuery: string,
): Promise<ConsentContext | ConsentRefusal> {
  if (!isSameOriginRequest(request)) return { status: 403, error: "Invalid request origin." };
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { status: 401, error: "Sign in to approve this connection." };
  const query = new URLSearchParams(oauthQuery);
  const clientId = query.get("client_id");
  const resource = query.get("resource");
  const issuer = oauthIssuer();
  if (!issuer) return { status: 500, error: "Authorization is unavailable." };
  const resolved = resource ? await resolveMcpResource(resource, issuer) : null;
  if (!clientId || !resolved || query.get("response_type") !== "code") {
    return { status: 400, error: "Invalid OAuth request." };
  }
  const access = await resolveDeploymentTargetAccess(
    { kind: "session", userId: session.user.id },
    resolved.target,
  );
  if (!access) return { status: 404, error: "MCP endpoint not found." };
  if (!canApproveMcpConnection(access.role)) {
    return { status: 403, error: "Only organisation owners and admins can connect MCP clients." };
  }
  return {
    userId: session.user.id,
    clientId,
    issuer,
    resource: resolved.resource,
    target: resolved.target,
    projectId: access.projectId,
  };
}
