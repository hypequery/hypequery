import type { CloudGatewayExecutionPermit } from "./execution-limiter";
import { gatewayLimiterIdentity } from "./execution-limiter";
import type { GatewayExecutionLimiter } from "./shared-limiter";

/**
 * Takes one permit from a server credential's gateway bucket for a control
 * call (minting a token, syncing tenants), so those share the credential's
 * rate and concurrency limits with its queries. Returns a 429 to send instead
 * when the bucket is full.
 */
export async function acquireCredentialPermit(
  credential: { readonly projectId: string; readonly credentialId: string },
  limiter?: GatewayExecutionLimiter,
): Promise<Extract<CloudGatewayExecutionPermit, { allowed: true }> | Response> {
  // Loaded on first use, so importing a handler doesn't configure the limiter.
  const resolved = limiter ?? (await import("./shared-limiter")).gatewayExecutionLimiter;
  const permit = await resolved.acquire({
    projectId: credential.projectId,
    identity: gatewayLimiterIdentity(credential.projectId, {
      kind: "credential",
      credentialId: credential.credentialId,
    }),
  });
  if (permit.allowed) return permit;
  return Response.json(
    {
      error: {
        code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
        message: "Too many gateway requests. Try again shortly.",
      },
    },
    {
      status: 429,
      headers: { "Cache-Control": "no-store", "Retry-After": String(permit.retryAfterSeconds) },
    },
  );
}
