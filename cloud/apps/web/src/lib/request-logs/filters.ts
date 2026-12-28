import { and, eq, gte, ilike, isNull, lt, ne, or, type SQL } from "drizzle-orm";

import { gatewayRequestLogs } from "@/db/schema";
import { retentionCutoff } from "@/lib/retention/cutoff";
import type { GatewayCacheStatus } from "./model";
import type { RequestLogOutcomeCategory } from "./outcome";
import type { RequestLogCursor } from "./cursor";
import type { RequestLogReasonFilter, RequestLogSource, RequestLogTarget } from "./query";

export type RequestLogFilterOptions = {
  /** How far back to look; without it, as far as the organisation keeps request logs. */
  readonly since?: Date;
  readonly now?: Date;
  readonly cursor?: RequestLogCursor | null;
  readonly transport?: "rest" | "mcp";
  readonly source?: RequestLogSource;
  readonly target?: RequestLogTarget;
  readonly outcomeCategory?: RequestLogOutcomeCategory;
  /** Refused requests, or one refusal reason. */
  readonly reason?: RequestLogReasonFilter;
  readonly datasetName?: string;
  /** One tenant's requests. */
  readonly tenantId?: string;
  /** One end user's requests, by the pseudonym the log stores. */
  readonly endUserSubjectHash?: string;
  readonly status?: "success" | "error";
  readonly cacheStatus?: GatewayCacheStatus;
  readonly search?: string;
};

const log = gatewayRequestLogs;

function targetFilter(target: RequestLogTarget | undefined): SQL | undefined {
  if (!target || target.kind === "all") return undefined;
  return target.kind === "published" ? isNull(log.draftId) : eq(log.draftId, target.draftId);
}

function sourceFilter(source: RequestLogSource | undefined): SQL | undefined {
  if (source === "mcp") return eq(log.transport, "mcp");
  if (source === "api") return and(eq(log.transport, "rest"), eq(log.actorKind, "credential"));
  // Anything that is not a key over REST is a member's own session.
  if (source === "app") return and(eq(log.transport, "rest"), ne(log.actorKind, "credential"));
  return undefined;
}

/**
 * The WHERE clause for one project's request history. The project is
 * always the first condition: no filter combination can widen a query past
 * the caller's own project, and draft rows are only ever matched inside it.
 * Rows past the organisation's period never match, whatever was asked for.
 */
export function requestLogFilter(projectId: string, options: RequestLogFilterOptions): SQL {
  const search = options.search?.trim().slice(0, 128);
  const filters = [
    eq(log.projectId, projectId),
    options.since ? gte(log.startedAt, options.since) : undefined,
    targetFilter(options.target),
    sourceFilter(options.source),
    options.transport ? eq(log.transport, options.transport) : undefined,
    options.outcomeCategory ? eq(log.outcomeCategory, options.outcomeCategory) : undefined,
    options.reason === "refused"
      ? eq(log.operation, "access")
      : options.reason
        ? eq(log.failureCode, options.reason)
        : undefined,
    options.datasetName ? eq(log.datasetName, options.datasetName) : undefined,
    options.tenantId ? eq(log.tenantId, options.tenantId) : undefined,
    options.endUserSubjectHash ? eq(log.endUserSubjectHash, options.endUserSubjectHash) : undefined,
    options.cacheStatus ? eq(log.cacheStatus, options.cacheStatus) : undefined,
    options.status === "success" ? lt(log.status, 400) : undefined,
    options.status === "error" ? gte(log.status, 400) : undefined,
    search
      ? or(
          ilike(log.requestId, `%${search}%`),
          ilike(log.traceId, `%${search}%`),
          ilike(log.path, `%${search}%`),
          ilike(log.datasetName, `%${search}%`),
          ilike(log.failureCode, `%${search}%`),
          ilike(log.outcomeCategory, `%${search}%`),
          ilike(log.tenantId, `%${search}%`),
          ilike(log.endUserSubjectHash, `${search.toLowerCase()}%`),
        )
      : undefined,
    options.cursor
      ? or(
          lt(log.startedAt, options.cursor.startedAt),
          and(
            eq(log.startedAt, options.cursor.startedAt),
            lt(log.requestId, options.cursor.requestId),
          ),
        )
      : undefined,
    gte(log.startedAt, retentionCutoff(projectId, "requestLogs", options.now ?? new Date())),
  ].filter((filter) => filter !== undefined);
  return and(...filters)!;
}
