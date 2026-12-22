import { publicAppOrigin } from "@/lib/endpoints/app-origin";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { looksLikeManagementToken } from "@/lib/management-tokens/token";
import { withoutCookie } from "@/lib/http/without-cookie";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import type { OperationActor, OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { findOperation, OPERATIONS } from "./registry";
import { newRequestId, operationFailure, runOperation } from "./run";

const MAX_BODY_BYTES = 256 * 1024;

function respond(body: unknown, status: number, requestId: string) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "x-hypequery-request-id": requestId },
  });
}

function hasBearer(request: Request) {
  return /^Bearer\s+\S/i.test(request.headers.get("authorization") ?? "");
}

function bearerToken(request: Request): string | null {
  return /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

/**
 * A management token acts as its user with their live role, narrowed
 * by the token's cap and project. It never falls back to a session: a bad,
 * revoked or expired token, or one whose user has left, is refused.
 */
async function managementTokenActor(token: string): Promise<OperationActor> {
  const { authenticateManagementToken } = await import("@/lib/management-tokens/store");
  const authenticated = await authenticateManagementToken(token);
  if (!authenticated) {
    throw new OperationError(
      "UNAUTHENTICATED",
      "This management token is invalid, expired or revoked, or its member has left the organisation.",
    );
  }
  return {
    userId: authenticated.userId,
    organizationId: authenticated.organizationId,
    organizationSlug: authenticated.organizationSlug,
    role: authenticated.role,
    via: "management-token",
    managementToken: {
      id: authenticated.tokenId,
      capabilities: authenticated.capabilities,
      projectId: authenticated.projectId,
    },
  };
}

async function readActor(request: Request, mutation: boolean): Promise<OperationActor> {
  const token = bearerToken(request);
  if (token && looksLikeManagementToken(token)) return managementTokenActor(token);
  const bearer = hasBearer(request);
  // A cookie rides along on any cross-site request; a bearer header can't.
  if (!bearer && mutation && !isSameOriginRequest(request)) {
    throw new OperationError(
      "INVALID_REQUEST_ORIGIN",
      "Cookie-authenticated changes must come from the hypequery app.",
    );
  }
  const context = await getOrganizationRequestContext(bearer ? withoutCookie(request) : request);
  if (!context)
    throw new OperationError("UNAUTHENTICATED", "No signed-in member for this organisation.");
  return {
    userId: context.session.user.id,
    organizationId: context.organization.id,
    organizationSlug: context.organization.slug,
    role: context.membership.role,
    via: bearer ? "bearer" : "cookie",
  };
}

async function readInput(request: Request, params: Record<string, string>) {
  const query = Object.fromEntries(new URL(request.url).searchParams);
  if (request.method === "GET" || request.method === "DELETE") return { ...query, ...params };
  const text = await readBoundedBody(request, MAX_BODY_BYTES).catch((error: unknown) => {
    throw new OperationError(
      "INVALID_INPUT",
      error instanceof RequestBodyTooLargeError
        ? "The request body is too large."
        : "The request body isn't valid UTF-8 JSON.",
    );
  });
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new OperationError("INVALID_INPUT", "The request body isn't valid JSON.");
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new OperationError("INVALID_INPUT", "The request body must be a JSON object.");
  }
  return { ...(body as Record<string, unknown>), ...params };
}

/**
 * Serves one `/v1` operation: match the route, authenticate, read the input,
 * then `runOperation` for everything an operation checks wherever it runs.
 */
export async function handleOperationRequest(
  request: Request,
  segments: readonly string[],
  operations: readonly OperationDefinition[] = OPERATIONS,
): Promise<Response> {
  const requestId = newRequestId();
  try {
    const matched = findOperation(request.method, segments, operations);
    if (!matched) {
      throw new OperationError(
        "OPERATION_NOT_FOUND",
        `No operation at ${request.method} /v1/${segments.join("/")}.`,
      );
    }
    const { operation, params } = matched;
    const actor = await readActor(request, operation.http.method !== "GET");
    const raw = await readInput(request, params);
    const result = await runOperation(operation, actor, raw, {
      requestId,
      origin: publicAppOrigin(request),
      request,
      channel: { surface: "v1", userAgent: request.headers.get("user-agent") },
    });
    return respond(result, 200, requestId);
  } catch (error) {
    const failure = operationFailure(error, requestId);
    return respond(failure.envelope, failure.status, requestId);
  }
}
