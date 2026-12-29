import { createHash } from "node:crypto";
import {
  validateProtocolDeploymentReleaseTarget,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import {
  authorizeMcpRequest,
  type McpAuthorizationFailure,
  type McpPrincipalContext,
} from "@/lib/mcp/authorization";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { MCP_STALE_CONTRACT_CODE } from "@/lib/mcp-catalog/discovery";
import { createMcpSessionPolicy, MCP_SESSION_HEADER } from "@/lib/mcp/session-policy";
import { createTargetDataExecutor } from "@/lib/mcp/target-executor";
import { withFeedbackTool } from "@/lib/mcp/feedback-tool";
import { isAskCall, withAskTool } from "@/lib/mcp/ask-tool";
import { MCP_ASK_TIMEOUT_MS } from "@/lib/mcp-catalog/request-budget";
import { closeMcpSession } from "@/lib/mcp/sessions";
import { endpointSlugFromHost } from "@/lib/endpoints/customer-host";
import { MCP_GATEWAY_ALLOWED_METHODS, handleMcpGatewayRequest } from "@/lib/mcp/gateway";
import { rpcError, tokenVerificationUnavailable } from "@/lib/mcp/http-boundary";
import {
  bearerChallenge,
  mcpResourceIdentifier,
  protectedResourceMetadataPath,
} from "@/lib/endpoints/protected-resource";

/** What a route resolved: the target, how to read the contract it serves, and the draft if any. */
export interface McpRouteContext {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly readSnapshot: (
    target: ProtocolDeploymentReleaseTarget,
  ) => Promise<ActiveDeploymentContract | undefined>;
  readonly draftId?: string;
}

/** Absent, unauthorized, and disabled are one answer: the endpoint is not here. */
function notFound() {
  return rpcError(404, -32601, "No MCP endpoint is published for this target.");
}

/** Points a refused caller at the metadata that says how to authenticate. */
function challenge(request: Request, error?: "invalid_token" | "insufficient_scope") {
  const url = new URL(request.url);
  const canonicalOrigin = endpointSlugFromHost(url.host) ? url.origin : undefined;
  const metadataUrl = mcpResourceIdentifier(
    protectedResourceMetadataPath(url.pathname),
    canonicalOrigin,
  );
  return { "WWW-Authenticate": bearerChallenge(metadataUrl, error) };
}

function refuse(request: Request, reason: McpAuthorizationFailure): Response {
  switch (reason) {
    case "invalid-credential":
      return rpcError(
        401,
        -32600,
        "The gateway credential is invalid or expired.",
        challenge(request, "invalid_token"),
      );
    case "unauthenticated":
      return rpcError(401, -32600, "Sign in or present a gateway credential.", challenge(request));
    case "verification-unavailable":
      return tokenVerificationUnavailable();
    case "missing-scope":
      // Named, because a credential holder can fix this by minting a new one.
      return rpcError(
        403,
        -32600,
        "This credential lacks the mcp:invoke scope.",
        challenge(request, "insufficient_scope"),
      );
    case "tenant-forbidden":
      return rpcError(403, -32600, "This credential cannot select that tenant.");
    case "untrusted-origin":
      return rpcError(403, -32600, "This origin cannot reach the hypequery MCP endpoint.");
    case "unknown-target":
      return notFound();
  }
}

type Authorized =
  | { readonly refusal: Response }
  | {
      readonly refusal?: undefined;
      readonly principal: McpPrincipalContext;
      readonly target: ProtocolDeploymentReleaseTarget;
    };

async function authorize(request: Request, context: McpRouteContext): Promise<Authorized> {
  let target;
  try {
    target = validateProtocolDeploymentReleaseTarget(context.target);
  } catch {
    return { refusal: notFound() };
  }

  const outcome = await authorizeMcpRequest(request, target);
  if (!outcome.ok) {
    const refusal = refuse(request, outcome.reason);
    if (outcome.refusal) {
      // Why, for the customer's Logs only: the caller's answer is unchanged.
      const { recordAccessRefusal, refusalPath } =
        await import("@/lib/request-logs/access-refusal-recorder");
      await recordAccessRefusal(
        outcome.refusal,
        { transport: "mcp", method: request.method, path: refusalPath(request) },
        refusal,
      );
    }
    return { refusal };
  }
  // End users answer from Published only, as on REST (decision 0015 §5).
  if (outcome.context.endUser && context.draftId) return { refusal: notFound() };
  return { principal: outcome.context, target };
}

/**
 * The generation a client says it listed against, if it says at all.
 *
 * A client that keeps an MCP session is pinned by the server, which remembers
 * the generation it listed (`session-policy.ts`). MCP has no field for a
 * client to say so itself, so this header is the way for a caller without a
 * session, such as an agent harness, to refuse to cross generations: a stale
 * value is answered with a correctable error on that call. The server never
 * sends `notifications/tools/list_changed`.
 *
 * Absent means the header pins nothing. Today's MCP clients do not send it.
 */
function pinnedRevision(request: Request): string | null {
  return request.headers.get("x-hypequery-activation-revision");
}

export async function handleMcpPost(request: Request, context: McpRouteContext) {
  const authorized = await authorize(request, context);
  if (authorized.refusal) return authorized.refusal;

  let snapshot;
  try {
    snapshot = await context.readSnapshot(authorized.target);
  } catch (error) {
    console.error("MCP gateway operation failed.", {
      code: "HQ_CLOUD_MCP_RUNTIME_UNAVAILABLE",
      ...(error instanceof Error ? { name: error.name, message: error.message } : {}),
    });
    return rpcError(503, -32603, "The active deployment could not be prepared.");
  }

  const pinned = pinnedRevision(request);
  if (pinned !== null && pinned !== snapshot?.activationRevision) {
    // Checked before the catalog is built, so a caller pinned to a generation
    // it may no longer use learns nothing about the one that replaced it.
    return rpcError(409, MCP_STALE_CONTRACT_CODE, "The pinned activation is no longer active.");
  }

  const sessions = createMcpSessionPolicy({
    request,
    principal: authorized.principal,
    activationRevision:
      context.draftId && snapshot
        ? createHash("sha256")
            .update(`${context.draftId}\0${snapshot.activationRevision}`)
            .digest("hex")
        : snapshot?.activationRevision,
  });

  return handleMcpGatewayRequest(request, {
    principal: authorized.principal,
    inspect: (message) => sessions.inspect(message),
    decorate: (message, headers) => sessions.decorate(message, headers),
    // An end user's `ask` runs a whole assistant turn; every other call keeps 30 s.
    ...(authorized.principal?.endUser && !context.draftId
      ? { deadlineFor: (message) => (isAskCall(message) ? MCP_ASK_TIMEOUT_MS : undefined) }
      : {}),
    // Every caller that reaches the endpoint, customers included, can report a
    // problem through hypequery_feedback (decision 0019 §§9, 13).
    createExecutor: async (executorContext) => {
      const data = await createTargetDataExecutor({
        request,
        target: authorized.target,
        snapshot,
        principal: executorContext.principal,
        signal: executorContext.signal,
        ...(context.draftId ? { draftId: context.draftId } : {}),
      });
      // An end user may also ask the managed assistant, on Published only.
      const tools =
        snapshot && executorContext.principal && !context.draftId
          ? withAskTool(data, {
              principal: executorContext.principal,
              snapshot,
              target: authorized.target,
              request,
            })
          : data;
      return withFeedbackTool(tools, {
        principal: authorized.principal,
        surface: context.draftId ? "draft_mcp" : "project_mcp",
        request,
      });
    },
  });
}

/** A client ending its session, per the MCP spec's DELETE semantics. */
export async function handleMcpDelete(request: Request, context: McpRouteContext) {
  const authorized = await authorize(request, context);
  if (authorized.refusal) return authorized.refusal;

  const presented = request.headers.get(MCP_SESSION_HEADER);
  if (!presented) {
    return rpcError(400, -32000, "This endpoint requires an Mcp-Session-Id header.");
  }
  // Closing one that was already gone is not an error worth distinguishing:
  // the client's intent is satisfied either way, and saying which ids exist
  // would be the only thing the distinction bought.
  await closeMcpSession(presented, authorized.principal);
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export async function handleMcpOptions(request: Request, context: McpRouteContext) {
  const { refusal } = await authorize(request, context);
  if (refusal) return refusal;
  return new Response(null, { status: 204, headers: { Allow: MCP_GATEWAY_ALLOWED_METHODS } });
}

export async function handleMcpGet(request: Request, context: McpRouteContext) {
  const { refusal } = await authorize(request, context);
  if (refusal) return refusal;
  // No server-initiated stream is offered yet, so there is nothing to open.
  return rpcError(405, -32600, "This endpoint accepts POST.", {
    Allow: MCP_GATEWAY_ALLOWED_METHODS,
  });
}
