import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import {
  retainedFailureDetail,
  retainedOrigin,
  type RequestLogFailureDetail,
  type RequestLogOrigin,
} from "./failure-detail";
import type { CloudExecutionOperation } from "@hypequery-app/execution-contract";

import { db } from "@/db";
import { mcpOAuthGrant, mcpOAuthClient } from "@/db/mcp-oauth-schema";
import {
  deploymentActivations,
  gatewayCredentials,
  gatewayRequestLogs,
  tenantMcpGrants,
  user,
} from "@/db/schema";
import {
  actorLabel,
  normalizeCacheStatus,
  summarizeRequestLogs,
  type GatewayCacheStatus,
  type RequestLogEntry,
  type RequestLogOperation,
  ALL_CUSTOMERS_TENANT,
} from "./model";
import type { RequestLogOutcomeCategory } from "./outcome";
import { encodeRequestLogCursor, type RequestLogCursor } from "./cursor";
import { requestLogFilter, type RequestLogFilterOptions } from "./filters";
import { requestLogBodyForViewer } from "./visibility";
import { retainedRequestBody } from "./semantic-body";
import { toPlainJson } from "@/lib/plain-json";
import { SHA256_HEX } from "@/lib/id-patterns";

/** `value` rounded into `[min, max]`. */
const clampInt = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(value)));

/** At most `max` characters; empty or missing is null. */
const truncate = (value: string | null | undefined, max: number) => value?.slice(0, max) || null;

const INT4_MAX = 2_147_483_647;

export type RecordGatewayRequestInput = {
  readonly requestId: string;
  readonly traceId: string;
  readonly projectId: string;
  readonly transport: "rest" | "mcp";
  readonly operation: RequestLogOperation;
  readonly datasetName?: string | null;
  readonly activationRevision?: string | null;
  readonly releaseIdentity?: string | null;
  readonly method: string;
  readonly path: string;
  /** The validated operation; only a dataset query or event operation is retained (`retainedRequestBody`). */
  readonly requestBody?: CloudExecutionOperation | null;
  readonly status: number;
  readonly durationMs: number;
  readonly responseBytes?: number | null;
  readonly cacheStatus: GatewayCacheStatus;
  readonly actorKind: "session" | "credential";
  readonly actorId: string;
  readonly tenantId?: string | null;
  /** Logged as `ALL_CUSTOMERS_TENANT` (decision 0022). */
  readonly allCustomers?: boolean;
  readonly endUserSubjectHash?: string | null;
  readonly tenantMcpGrantId?: string | null;
  readonly draftId?: string | null;
  readonly outcomeCategory: RequestLogOutcomeCategory;
  readonly failureCode?: string | null;
  readonly failureDetail?: RequestLogFailureDetail | null;
  readonly origin?: RequestLogOrigin | null;
  readonly responseRows?: number | null;
  readonly startedAt: Date;
  readonly completedAt: Date;
};

export async function recordGatewayRequest(input: RecordGatewayRequestInput) {
  // Re-validate at the persistence boundary so an accidental raw-body caller
  // cannot add unrecognized fields to customer-visible request history.
  const semanticQuery = retainedRequestBody(input.requestBody);
  await db
    .insert(gatewayRequestLogs)
    .values({
      requestId: input.requestId,
      traceId: input.traceId.slice(0, 32),
      projectId: input.projectId,
      transport: input.transport,
      operation: input.operation,
      datasetName: truncate(input.datasetName, 128),
      activationRevision: truncate(input.activationRevision, 128),
      releaseIdentity: truncate(input.releaseIdentity, 128),
      method: input.method.slice(0, 12),
      path: input.path.slice(0, 512),
      requestBody: semanticQuery === null ? null : toPlainJson(semanticQuery),
      requestBodyValidated: semanticQuery !== null,
      status: clampInt(input.status, 100, 599),
      durationMs: clampInt(input.durationMs, 0, 300_000),
      responseBytes:
        input.responseBytes == null ? null : clampInt(input.responseBytes, 0, INT4_MAX),
      cacheStatus: input.cacheStatus,
      actorKind: input.actorKind,
      actorId: input.actorId,
      tenantId: input.allCustomers ? ALL_CUSTOMERS_TENANT : truncate(input.tenantId, 128),
      // Only a SHA-256 hex digest is a pseudonym; anything else is dropped
      // rather than risk a raw subject reaching history.
      endUserSubjectHash:
        input.endUserSubjectHash && SHA256_HEX.test(input.endUserSubjectHash)
          ? input.endUserSubjectHash
          : null,
      tenantMcpGrantId: truncate(input.tenantMcpGrantId, 64),
      draftId: input.draftId || null,
      outcomeCategory: input.outcomeCategory,
      failureCode: truncate(input.failureCode, 128),
      failureDetail: retainedFailureDetail(input.failureDetail),
      origin: retainedOrigin(input.origin),
      responseRows: input.responseRows == null ? null : clampInt(input.responseRows, 0, INT4_MAX),
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    })
    .onConflictDoNothing({ target: gatewayRequestLogs.requestId });
}

/** The columns one request log entry is read from, shared by the list and by one request. */
const entryColumns = {
  requestId: gatewayRequestLogs.requestId,
  traceId: gatewayRequestLogs.traceId,
  draftId: gatewayRequestLogs.draftId,
  transport: gatewayRequestLogs.transport,
  operation: gatewayRequestLogs.operation,
  datasetName: gatewayRequestLogs.datasetName,
  activationRevision: gatewayRequestLogs.activationRevision,
  releaseIdentity: gatewayRequestLogs.releaseIdentity,
  publishedVersion: deploymentActivations.publishedVersion,
  method: gatewayRequestLogs.method,
  path: gatewayRequestLogs.path,
  requestBody: gatewayRequestLogs.requestBody,
  requestBodyValidated: gatewayRequestLogs.requestBodyValidated,
  status: gatewayRequestLogs.status,
  durationMs: gatewayRequestLogs.durationMs,
  responseBytes: gatewayRequestLogs.responseBytes,
  cacheStatus: gatewayRequestLogs.cacheStatus,
  actorKind: gatewayRequestLogs.actorKind,
  actorId: gatewayRequestLogs.actorId,
  credentialLabel: gatewayCredentials.label,
  tenantId: gatewayRequestLogs.tenantId,
  endUserSubjectHash: gatewayRequestLogs.endUserSubjectHash,
  endUserLabel: tenantMcpGrants.subjectLabel,
  outcomeCategory: gatewayRequestLogs.outcomeCategory,
  failureCode: gatewayRequestLogs.failureCode,
  failureDetail: gatewayRequestLogs.failureDetail,
  origin: gatewayRequestLogs.origin,
  responseRows: gatewayRequestLogs.responseRows,
  startedAt: gatewayRequestLogs.startedAt,
  completedAt: gatewayRequestLogs.completedAt,
};

/** Every entry read joins the key's label, the grant's label (when shown) and the activation. */
function entryQuery(includeEndUserLabels: boolean) {
  return db
    .select(entryColumns)
    .from(gatewayRequestLogs)
    .leftJoin(gatewayCredentials, eq(gatewayCredentials.id, gatewayRequestLogs.actorId))
    .leftJoin(tenantMcpGrants, includeEndUserLabels ? grantOfLogRow() : sql`false`)
    .leftJoin(deploymentActivations, activationOfLogRow())
    .$dynamic();
}

/** What of each request the viewer may read. */
type RequestLogContent = {
  readonly includeRequestBodies?: boolean;
  /** Off for a member with closed datasets (`requestLogDatasetScope`): no query, no failure detail. */
  readonly includeDetail?: boolean;
};

type EntryRow = Awaited<ReturnType<typeof entryQuery>>[number];

function toRequestLogEntry(
  row: EntryRow,
  { includeRequestBodies, includeDetail = true }: RequestLogContent,
): RequestLogEntry {
  return {
    requestId: row.requestId,
    traceId: row.traceId,
    draftId: row.draftId,
    transport: row.transport,
    operation: row.operation,
    datasetName: row.datasetName,
    activationRevision: row.activationRevision,
    releaseIdentity: row.releaseIdentity,
    // A draft's traffic has no activation, so no published version.
    releaseVersion: row.publishedVersion == null ? null : `v${row.publishedVersion}`,
    method: row.method,
    path: row.path,
    requestBody: requestLogBodyForViewer(
      row.requestBodyValidated ? row.requestBody : null,
      includeDetail && includeRequestBodies === true,
    ),
    status: row.status,
    durationMs: row.durationMs,
    responseBytes: row.responseBytes,
    cacheStatus: normalizeCacheStatus(row.cacheStatus),
    actorKind: row.actorKind === "credential" ? "credential" : "session",
    actorLabel: actorLabel(
      row.actorKind,
      row.actorKind === "credential" ? row.credentialLabel : null,
    ),
    endUser: row.endUserSubjectHash
      ? { subjectHash: row.endUserSubjectHash, label: row.endUserLabel ?? null }
      : null,
    tenantId: row.tenantId,
    outcomeCategory: row.outcomeCategory,
    failureCode: row.failureCode,
    // Re-checked on read: only the allow-listed shape reaches the page.
    failureDetail: includeDetail ? retainedFailureDetail(row.failureDetail) : null,
    origin: retainedOrigin(row.origin),
    responseRows: row.responseRows,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

/** How long request history is kept, and so how far back one request can be found. */
export const REQUEST_LOG_RETENTION_DAYS = 7;
const retentionStart = (now: Date) =>
  new Date(now.getTime() - REQUEST_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1_000);

/**
 * One request by its ID, for explaining an answer: the same entry the
 * list shows, under the same body and end-user label rules. The project is
 * part of the lookup, so an ID from another project or organization is simply
 * not found, and a row past retention is not found even before cleanup runs.
 */
export async function getRequestLogEntry(
  projectId: string,
  requestId: string,
  options: {
    readonly now?: Date;
    readonly includeEndUserLabels?: boolean;
    readonly openDatasets?: readonly string[];
  } & RequestLogContent = {},
): Promise<RequestLogEntry | null> {
  const now = options.now ?? new Date();
  const since = retentionStart(now);
  const rows = await entryQuery(options.includeEndUserLabels === true)
    .where(
      and(
        eq(gatewayRequestLogs.projectId, projectId),
        eq(gatewayRequestLogs.requestId, requestId),
        gte(gatewayRequestLogs.startedAt, since),
        options.openDatasets
          ? inArray(gatewayRequestLogs.datasetName, [...options.openDatasets])
          : undefined,
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? Object.freeze(toRequestLogEntry(row, options)) : null;
}

/**
 * The activation that served a log row, in the row's own project: its
 * published version is the "v12" a support person recognises.
 */
function activationOfLogRow() {
  return and(
    eq(deploymentActivations.revision, gatewayRequestLogs.activationRevision),
    eq(deploymentActivations.projectId, gatewayRequestLogs.projectId),
  )!;
}

export async function getRequestLogOverview(
  projectId: string,
  options: {
    readonly now?: Date;
    readonly since?: Date;
    readonly limit?: number;
    readonly cursor?: RequestLogCursor | null;
    /**
     * Show a tenant MCP grant's email or name beside its requests. Only for
     * viewers who may list grants (`embed:manage`); others see the pseudonym.
     */
    readonly includeEndUserLabels?: boolean;
  } & RequestLogContent &
    Partial<RequestLogFilterOptions> = {},
) {
  const now = options.now ?? new Date();
  const since = options.since ?? retentionStart(now);
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const rows = await entryQuery(options.includeEndUserLabels === true)
    .where(
      requestLogFilter(projectId, {
        ...options,
        since,
      }),
    )
    .orderBy(desc(gatewayRequestLogs.startedAt), desc(gatewayRequestLogs.requestId))
    .limit(limit + 1);

  const pageRows = rows.slice(0, limit);

  const entries: RequestLogEntry[] = pageRows.map((row) => toRequestLogEntry(row, options));

  return Object.freeze({
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    summary: summarizeRequestLogs(entries),
    retentionDays: REQUEST_LOG_RETENTION_DAYS,
    nextCursor:
      rows.length > limit && pageRows.length
        ? encodeRequestLogCursor({
            startedAt: pageRows[pageRows.length - 1]!.startedAt,
            requestId: pageRows[pageRows.length - 1]!.requestId,
          })
        : null,
  });
}

/**
 * The grant a log row's end user signed in with, in the same project and
 * for the same tenant: a grant ID copied from another project can't lend
 * its label to this one's history.
 */
function grantOfLogRow() {
  return and(
    eq(tenantMcpGrants.id, gatewayRequestLogs.tenantMcpGrantId),
    eq(tenantMcpGrants.projectId, gatewayRequestLogs.projectId),
    eq(tenantMcpGrants.tenantKey, gatewayRequestLogs.tenantId),
  )!;
}

/** One grouped slice of request history, as `readBreakingUsageRows` returns it. */
export type UsageRow = {
  readonly actorKind: string;
  readonly actorId: string;
  readonly actorLabel: string | null;
  readonly transport: "rest" | "mcp";
  readonly datasetName: string | null;
  /** The validated semantic query, or null when none was retained. */
  readonly requestBody: unknown;
  readonly requests: number;
  readonly lastSeenAt: Date;
};

/** Distinct query shapes kept for the breaking-change match; the newest win. */
export const BREAKING_USAGE_ROW_LIMIT = 2_000;

/**
 * Published request history grouped by caller and query shape, for the
 * "this draft breaks key X" match. Only API keys (any transport) and MCP
 * clients count as callers; a member's own session over REST is the app.
 * Rows are scoped to one project and exclude draft staging traffic.
 */
export async function readBreakingUsageRows(
  projectId: string,
  options: { readonly since: Date; readonly until?: Date; readonly datasets: readonly string[] },
): Promise<{ readonly rows: readonly UsageRow[]; readonly truncated: boolean }> {
  if (!options.datasets.length) return { rows: [], truncated: false };
  const lastSeenAt = sql<Date>`max(${gatewayRequestLogs.startedAt})`.mapWith(
    gatewayRequestLogs.startedAt,
  );
  const rows = await db
    .select({
      actorKind: gatewayRequestLogs.actorKind,
      actorId: gatewayRequestLogs.actorId,
      transport: gatewayRequestLogs.transport,
      datasetName: gatewayRequestLogs.datasetName,
      requestBody: gatewayRequestLogs.requestBody,
      requestBodyValidated: gatewayRequestLogs.requestBodyValidated,
      credentialLabel: gatewayCredentials.label,
      userName: user.name,
      mcpClientName: mcpOAuthClient.name,
      requests: sql<number>`count(*)::int`,
      lastSeenAt,
    })
    .from(gatewayRequestLogs)
    .leftJoin(
      gatewayCredentials,
      and(
        eq(gatewayRequestLogs.actorKind, "credential"),
        eq(gatewayCredentials.id, gatewayRequestLogs.actorId),
        eq(gatewayCredentials.projectId, gatewayRequestLogs.projectId),
      ),
    )
    .leftJoin(
      mcpOAuthGrant,
      and(
        eq(gatewayRequestLogs.actorKind, "credential"),
        eq(mcpOAuthGrant.id, gatewayRequestLogs.actorId),
        eq(mcpOAuthGrant.projectId, gatewayRequestLogs.projectId),
      ),
    )
    .leftJoin(mcpOAuthClient, eq(mcpOAuthClient.clientId, mcpOAuthGrant.clientId))
    .leftJoin(
      user,
      and(eq(gatewayRequestLogs.actorKind, "session"), eq(user.id, gatewayRequestLogs.actorId)),
    )
    .where(
      and(
        requestLogFilter(projectId, { since: options.since, target: { kind: "published" } }),
        options.until ? lt(gatewayRequestLogs.startedAt, options.until) : undefined,
        // Reading a schema is not depending on its query shape.
        eq(gatewayRequestLogs.operation, "dataset-query"),
        inArray(gatewayRequestLogs.datasetName, [...options.datasets]),
        or(eq(gatewayRequestLogs.actorKind, "credential"), eq(gatewayRequestLogs.transport, "mcp")),
      ),
    )
    .groupBy(
      gatewayRequestLogs.actorKind,
      gatewayRequestLogs.actorId,
      gatewayRequestLogs.transport,
      gatewayRequestLogs.datasetName,
      gatewayRequestLogs.requestBody,
      gatewayRequestLogs.requestBodyValidated,
      gatewayCredentials.label,
      user.name,
      mcpOAuthClient.name,
    )
    .orderBy(desc(lastSeenAt))
    .limit(BREAKING_USAGE_ROW_LIMIT + 1);

  /** A caller over MCP, by its OAuth client or its member; null leaves `actorLabel`'s fallback. */
  const viaMcp = (name: string | null) => (name ? `MCP · ${name}` : null);
  return {
    truncated: rows.length > BREAKING_USAGE_ROW_LIMIT,
    rows: rows.slice(0, BREAKING_USAGE_ROW_LIMIT).map((row) => ({
      actorKind: row.actorKind,
      actorId: row.actorId,
      actorLabel:
        row.actorKind === "credential"
          ? (row.credentialLabel ?? viaMcp(row.mcpClientName))
          : viaMcp(row.userName),
      transport: row.transport,
      datasetName: row.datasetName,
      requestBody: row.requestBodyValidated ? row.requestBody : null,
      requests: row.requests,
      lastSeenAt: row.lastSeenAt,
    })),
  };
}
