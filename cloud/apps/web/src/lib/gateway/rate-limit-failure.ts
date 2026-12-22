import type { GatewayLimitRefusal } from "../limits/execution-limiter";

/**
 * The code and message for a limiter refusal, the same on REST and MCP.
 * Per-user and per-tenant refusals are named, so a caller can
 * tell its own allowance from the shared one; see `docs/app-architecture.md`
 * § Per-user MCP limits and § Per-tenant limits.
 */
export function rateLimitFailure(refusedBy: GatewayLimitRefusal | undefined) {
  switch (refusedBy) {
    case "user-rate":
      return {
        code: "HQ_CLOUD_USER_RATE_LIMITED",
        message: "Too many queries for this user. Try again shortly.",
      } as const;
    case "user-daily-quota":
      return {
        code: "HQ_CLOUD_USER_DAILY_QUOTA_EXCEEDED",
        message: "This user has reached today's query limit. It resets at 00:00 UTC.",
      } as const;
    case "tenant-rate":
      return {
        code: "HQ_CLOUD_TENANT_RATE_LIMITED",
        message: "Too many queries for this customer. Try again shortly.",
      } as const;
    case "tenant-daily-quota":
      return {
        code: "HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED",
        message: "This customer has reached today's query limit. It resets at 00:00 UTC.",
      } as const;
    case undefined:
      return {
        code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
        message: "Too many gateway requests. Try again shortly.",
      } as const;
  }
}
