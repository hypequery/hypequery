import type { RequestLogFailureDetail, RequestLogOrigin } from "./failure-detail";
import type { RequestLogOutcomeCategory } from "./outcome";

export type GatewayCacheStatus = "hit" | "miss" | "bypass" | "not-applicable";

/**
 * What a logged invocation did. Only `dataset-query` and `event-query` (a
 * funnel or retention on the events route, AN-V3) run against the warehouse
 * and are ever metered; the two MCP discovery tools are logged
 * so a tenant's whole session shows in history, but cost nothing. `access` is
 * a request refused before it reached a dataset: its failure code says
 * why, for the customer, where the caller got a deliberately uniform refusal.
 */
export const REQUEST_LOG_OPERATIONS = [
  "dataset-query",
  "event-query",
  "dataset-list",
  "dataset-schema",
  "access",
] as const;
export type RequestLogOperation = (typeof REQUEST_LOG_OPERATIONS)[number];

/**
 * The end user behind a request, as the app may show them: the ledger's
 * pseudonym, and the email or name from their tenant MCP grant when the
 * viewer may see grants and the grant still exists.
 */
export type RequestLogEndUser = {
  readonly subjectHash: string;
  readonly label: string | null;
};

/** How an end user is named when no grant label may be shown. */
export function endUserPseudonym(subjectHash: string): string {
  return `User ${subjectHash.slice(0, 8)}`;
}

export function endUserDisplayName(endUser: RequestLogEndUser): string {
  return endUser.label ?? endUserPseudonym(endUser.subjectHash);
}

/**
 * What request history calls a caller: its own label, else an API key for a
 * credential, or `session` for a member's session (the dashboard in request
 * history; an MCP client among the callers a draft breaks).
 */
export function actorLabel(
  kind: string,
  label: string | null | undefined,
  session = "Dashboard session",
): string {
  return label ?? (kind === "credential" ? "API key" : session);
}

export type RequestLogEntry = {
  readonly requestId: string;
  readonly traceId: string | null;
  /** Set when a draft's staging URL served the request; null for Published. */
  readonly draftId: string | null;
  readonly transport: "rest" | "mcp";
  readonly operation: RequestLogOperation;
  readonly datasetName: string | null;
  readonly activationRevision: string | null;
  readonly releaseIdentity: string | null;
  /** The published version (`v12`) the activation served; null for drafts and older rows. */
  readonly releaseVersion: string | null;
  readonly method: string;
  readonly path: string;
  readonly requestBody: unknown | null;
  readonly status: number;
  readonly durationMs: number;
  readonly responseBytes: number | null;
  readonly cacheStatus: GatewayCacheStatus;
  readonly actorKind: "session" | "credential";
  /** The key or session the request authenticated with, or the credential an end user acted under. */
  readonly actorLabel: string;
  /** Set when the request was made for one of a tenant's end users. */
  readonly endUser: RequestLogEndUser | null;
  readonly tenantId: string | null;
  readonly outcomeCategory: RequestLogOutcomeCategory | null;
  readonly failureCode: string | null;
  /** Where the failure points: an input path, refused fields. */
  readonly failureDetail?: RequestLogFailureDetail | null;
  /** The app screen that asked, e.g. a dashboard tile. */
  readonly origin?: RequestLogOrigin | null;
  readonly responseRows: number | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
};

/**
 * What the log stores as the tenant of a member's query across every customer
 * (decision 0022). A real tenant identifier can't contain `*`, so it never
 * collides with one, and metering never sees it: the usage ledger reads the
 * request's own tenant, which such a query doesn't have.
 */
export const ALL_CUSTOMERS_TENANT = "*";

/** The tenant as Logs shows it. */
export function tenantLabel(tenantId: string) {
  return tenantId === ALL_CUSTOMERS_TENANT ? "All customers" : tenantId;
}

export type RequestLogSummary = {
  readonly requestCount: number;
  readonly errorRate: number;
  readonly p50DurationMs: number | null;
  readonly p95DurationMs: number | null;
  readonly cacheHitRate: number | null;
};

function percentile(sorted: readonly number[], value: number) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(value * sorted.length) - 1)]!;
}

export function summarizeRequestLogs(
  entries: readonly Pick<RequestLogEntry, "status" | "durationMs" | "cacheStatus">[],
): RequestLogSummary {
  const durations = entries.map((entry) => entry.durationMs).sort((a, b) => a - b);
  const errors = entries.filter((entry) => entry.status >= 400).length;
  const cacheable = entries.filter(
    (entry) => entry.cacheStatus === "hit" || entry.cacheStatus === "miss",
  );
  const hits = cacheable.filter((entry) => entry.cacheStatus === "hit").length;

  return Object.freeze({
    requestCount: entries.length,
    errorRate: entries.length ? errors / entries.length : 0,
    p50DurationMs: percentile(durations, 0.5),
    p95DurationMs: percentile(durations, 0.95),
    cacheHitRate: cacheable.length ? hits / cacheable.length : null,
  });
}

export function normalizeCacheStatus(value: string | null): GatewayCacheStatus {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "hit" || normalized === "miss" || normalized === "bypass") {
    return normalized;
  }
  return "not-applicable";
}
