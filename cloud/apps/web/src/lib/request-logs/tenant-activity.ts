import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";

import { db } from "@/db";
import { gatewayRequestLogs, tenantMcpGrants } from "@/db/schema";
import { requestLogFilter } from "./filters";
import type { RequestLogEndUser } from "./model";

/** How many datasets, users and error kinds one view lists. */
export const TENANT_ACTIVITY_LIST_LIMIT = 25;

export type TenantActivity = {
  readonly tenantId: string;
  readonly since: string;
  readonly calls: number;
  readonly queries: number;
  readonly discoveryCalls: number;
  readonly errors: number;
  /** Distinct end users by pseudonym; calls made for no end user aren't counted. */
  readonly users: number;
  readonly datasets: readonly {
    readonly datasetName: string;
    readonly calls: number;
    readonly queries: number;
    readonly errors: number;
    readonly lastSeenAt: string;
  }[];
  readonly endUsers: readonly (RequestLogEndUser & {
    readonly calls: number;
    readonly errors: number;
    readonly lastSeenAt: string;
  })[];
  readonly failures: readonly {
    readonly outcomeCategory: string | null;
    readonly failureCode: string | null;
    readonly count: number;
  }[];
};

const log = gatewayRequestLogs;
const count = sql<number>`count(*)::int`;
const errorCount = sql<number>`(count(*) filter (where ${log.status} >= 400))::int`;
const queryCount = sql<number>`(count(*) filter (where ${log.operation} in ('dataset-query', 'event-query')))::int`;
/** Requests refused before any dataset: errors, but neither queries nor discovery. */
const refusedCount = sql<number>`(count(*) filter (where ${log.operation} = 'access'))::int`;
const lastSeenAt = sql<Date>`max(${log.startedAt})`.mapWith(log.startedAt);

/**
 * One tenant's recent activity from request history: calls, distinct
 * end users, datasets used and errors. Scoped exactly like the Logs list:
 * `requestLogFilter` puts the caller's project first, so a tenant key
 * that also exists in another organisation's project never matches its
 * rows, and a grant label is only read from a grant in the same project
 * and tenant. Best-effort, like the history it reads.
 */
export async function getTenantActivity(
  projectId: string,
  tenantId: string,
  options: {
    readonly since: Date;
    /** Grant labels, for viewers who may list grants (`embed:manage`). */
    readonly includeEndUserLabels?: boolean;
  },
): Promise<TenantActivity> {
  const scope = requestLogFilter(projectId, { since: options.since, tenantId });
  const [totals, datasets, endUsers, failures] = await Promise.all([
    db
      .select({
        calls: count,
        queries: queryCount,
        refused: refusedCount,
        errors: errorCount,
        users: sql<number>`count(distinct ${log.endUserSubjectHash})::int`,
      })
      .from(log)
      .where(scope),
    db
      .select({
        datasetName: log.datasetName,
        calls: count,
        queries: queryCount,
        errors: errorCount,
        lastSeenAt,
      })
      .from(log)
      .where(and(scope, isNotNull(log.datasetName)))
      .groupBy(log.datasetName)
      .orderBy(desc(count), log.datasetName)
      .limit(TENANT_ACTIVITY_LIST_LIMIT),
    db
      .select({
        subjectHash: log.endUserSubjectHash,
        label: sql<string | null>`max(${tenantMcpGrants.subjectLabel})`,
        calls: count,
        errors: errorCount,
        lastSeenAt,
      })
      .from(log)
      .leftJoin(
        tenantMcpGrants,
        options.includeEndUserLabels === true
          ? and(
              eq(tenantMcpGrants.id, log.tenantMcpGrantId),
              eq(tenantMcpGrants.projectId, log.projectId),
              eq(tenantMcpGrants.tenantKey, log.tenantId),
            )
          : sql`false`,
      )
      .where(and(scope, isNotNull(log.endUserSubjectHash)))
      .groupBy(log.endUserSubjectHash)
      .orderBy(desc(lastSeenAt))
      .limit(TENANT_ACTIVITY_LIST_LIMIT),
    db
      .select({
        outcomeCategory: log.outcomeCategory,
        failureCode: log.failureCode,
        count,
      })
      .from(log)
      .where(and(scope, gte(log.status, 400)))
      .groupBy(log.outcomeCategory, log.failureCode)
      .orderBy(desc(count))
      .limit(TENANT_ACTIVITY_LIST_LIMIT),
  ]);
  const total = totals[0] ?? { calls: 0, queries: 0, refused: 0, errors: 0, users: 0 };

  return Object.freeze({
    tenantId,
    since: options.since.toISOString(),
    calls: total.calls,
    queries: total.queries,
    discoveryCalls: total.calls - total.queries - total.refused,
    errors: total.errors,
    users: total.users,
    datasets: datasets.map((row) => ({
      datasetName: row.datasetName!,
      calls: row.calls,
      queries: row.queries,
      errors: row.errors,
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
    endUsers: endUsers.map((row) => ({
      subjectHash: row.subjectHash!,
      label: row.label ?? null,
      calls: row.calls,
      errors: row.errors,
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
    failures: failures.map((row) => ({
      outcomeCategory: row.outcomeCategory,
      failureCode: row.failureCode,
      count: row.count,
    })),
  });
}
