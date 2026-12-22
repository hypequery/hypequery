import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

/**
 * Runs a dataset query through the gateway's own execute path with the end
 * user's token from `request`, so authentication, tenant, enforced
 * constraints, the permission set, rate limits, metering and request logs
 * apply exactly as they do for a query the browser sends itself.
 */
export async function gatewayQuery(
  request: Request,
  target: ProtocolDeploymentReleaseTarget,
  path: string,
  body: unknown,
  /** Aborts the query; without one, the end user's request decides. */
  signal: AbortSignal = request.signal,
) {
  const { handleExecuteRequest } = await import("@/lib/gateway/execute-handler");
  const { readActiveDeploymentContract } = await import("@/lib/control-plane/active-contract");
  const authorization = request.headers.get("authorization");
  // Continue the caller's trace so the gateway invocation span joins it.
  const traceparent = request.headers.get("traceparent");
  return handleExecuteRequest(
    new Request(new URL(path, request.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization } : {}),
        ...(traceparent ? { traceparent } : {}),
      },
      body: JSON.stringify(body),
      signal,
    }),
    path.split("/").filter(Boolean),
    { target, readSnapshot: readActiveDeploymentContract },
  );
}
