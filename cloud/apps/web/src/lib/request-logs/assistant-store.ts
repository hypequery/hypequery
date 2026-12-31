import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { db } from "@/db";
import { member, user } from "@/db/auth-schema";
import { assistantRequestLogs, projects } from "@/db/schema";
import { retentionCutoff } from "@/lib/retention/cutoff";
import {
  ASSISTANT_LOG_ERROR_OUTCOMES,
  assistantLogToolCalls,
  isAssistantLogError,
  type AssistantLogEntry,
  type AssistantLogSurface,
} from "./assistant-model";
import { assistantRequestRow, type RecordAssistantRequestInput } from "./assistant-row";
import { encodeRequestLogCursor, type RequestLogCursor } from "./cursor";
import { endUserPseudonym, summarizeRequestLogs } from "./model";
import type { RequestLogTarget } from "./query";

export type { RecordAssistantRequestInput } from "./assistant-row";

export async function recordAssistantRequest(input: RecordAssistantRequestInput) {
  const row = assistantRequestRow(input);
  await db
    .insert(assistantRequestLogs)
    .values({
      ...row,
      organizationId: sql`(select ${projects.organizationId} from ${projects} where ${projects.id} = ${row.projectId})`,
    })
    .onConflictDoNothing({ target: assistantRequestLogs.requestId });
}

export type AssistantLogFilterOptions = {
  /** How far back to look; without it, as far as the organisation keeps request logs. */
  readonly since?: Date;
  readonly now?: Date;
  readonly cursor?: RequestLogCursor | null;
  readonly surface?: AssistantLogSurface;
  readonly target?: RequestLogTarget;
  readonly status?: "success" | "error";
  readonly tenantId?: string;
  readonly endUserSubjectHash?: string;
  readonly search?: string;
};

const log = assistantRequestLogs;
const ERROR_OUTCOMES = ASSISTANT_LOG_ERROR_OUTCOMES;

/** The project is always the first condition and the period always applies, as for gateway history. */
export function assistantLogFilter(projectId: string, options: AssistantLogFilterOptions): SQL {
  const search = options.search?.trim().slice(0, 128);
  const target = options.target;
  const filters = [
    eq(log.projectId, projectId),
    options.since ? gte(log.startedAt, options.since) : undefined,
    options.surface ? eq(log.surface, options.surface) : undefined,
    target?.kind === "published" ? isNull(log.draftId) : undefined,
    target?.kind === "draft" ? eq(log.draftId, target.draftId) : undefined,
    options.status === "success" ? notInArray(log.outcome, [...ERROR_OUTCOMES]) : undefined,
    options.status === "error" ? inArray(log.outcome, [...ERROR_OUTCOMES]) : undefined,
    options.tenantId ? eq(log.tenantId, options.tenantId) : undefined,
    options.endUserSubjectHash ? eq(log.endUserSubjectHash, options.endUserSubjectHash) : undefined,
    search
      ? or(
          ilike(log.requestId, `%${search}%`),
          ilike(log.outcome, `%${search}%`),
          ilike(log.errorCode, `%${search}%`),
          ilike(log.tenantId, `%${search}%`),
          ilike(log.model, `%${search}%`),
          ilike(log.threadId, `%${search}%`),
          // A data request ID finds the turn whose tool made it.
          sql`${log.toolCalls}::text ilike ${`%${search}%`}`,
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

export async function getAssistantLogOverview(
  projectId: string,
  options: { readonly limit?: number } & AssistantLogFilterOptions = {},
) {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const rows = await db
    .select({
      requestId: log.requestId,
      surface: log.surface,
      draftId: log.draftId,
      threadId: log.threadId,
      actorKind: log.actorKind,
      endUserSubjectHash: log.endUserSubjectHash,
      // A member's name, only while they still belong to this project's organization.
      memberName: user.name,
      tenantId: log.tenantId,
      model: log.model,
      inputTokens: log.inputTokens,
      outputTokens: log.outputTokens,
      cacheReadTokens: log.cacheReadTokens,
      cacheWriteTokens: log.cacheWriteTokens,
      modelRequests: log.modelRequests,
      toolCalls: log.toolCalls,
      status: log.status,
      outcome: log.outcome,
      errorCode: log.errorCode,
      durationMs: log.durationMs,
      startedAt: log.startedAt,
      completedAt: log.completedAt,
    })
    .from(log)
    .leftJoin(
      member,
      and(
        eq(log.actorKind, "member"),
        eq(member.userId, log.actorId),
        eq(member.organizationId, log.organizationId),
      ),
    )
    .leftJoin(user, eq(user.id, member.userId))
    .where(assistantLogFilter(projectId, options))
    .orderBy(desc(log.startedAt), desc(log.requestId))
    .limit(limit + 1);

  const pageRows = rows.slice(0, limit);
  const entries: AssistantLogEntry[] = pageRows.map((row) => ({
    requestId: row.requestId,
    surface: row.surface,
    draftId: row.draftId,
    threadId: row.threadId,
    actorKind: row.actorKind,
    actorLabel:
      row.actorKind === "member"
        ? (row.memberName ?? "Former member")
        : row.endUserSubjectHash
          ? endUserPseudonym(row.endUserSubjectHash)
          : "End user",
    endUserSubjectHash: row.endUserSubjectHash,
    tenantId: row.tenantId,
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    modelRequests: row.modelRequests,
    toolCalls: assistantLogToolCalls(Array.isArray(row.toolCalls) ? row.toolCalls : []),
    status: row.status,
    outcome: row.outcome,
    errorCode: row.errorCode,
    durationMs: row.durationMs,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  }));

  return Object.freeze({
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    // The same summary as data requests: an error is any turn that didn't answer.
    summary: summarizeRequestLogs(
      entries.map((entry) => ({
        status: isAssistantLogError(entry.outcome) ? Math.max(400, entry.status) : 200,
        durationMs: entry.durationMs,
        cacheStatus: "not-applicable" as const,
      })),
    ),
    nextCursor:
      rows.length > limit && pageRows.length
        ? encodeRequestLogCursor({
            startedAt: pageRows[pageRows.length - 1]!.startedAt,
            requestId: pageRows[pageRows.length - 1]!.requestId,
          })
        : null,
  });
}

export type AssistantLogOverview = Awaited<ReturnType<typeof getAssistantLogOverview>>;
