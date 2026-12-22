import {
  assistantLogCode,
  assistantLogCount,
  assistantLogModel,
  assistantLogSubjectHash,
  assistantLogToolCalls,
  type AssistantActor,
  type AssistantLogOutcome,
  type AssistantLogSurface,
  type AssistantToolCall,
} from "./assistant-model";

export type RecordAssistantRequestInput = {
  readonly requestId: string;
  readonly projectId: string;
  readonly surface: AssistantLogSurface;
  readonly draftId?: string | null;
  readonly threadId?: string | null;
  readonly actor: AssistantActor;
  readonly tenantId?: string | null;
  readonly model?: string | null;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly modelRequests?: number;
  readonly toolCalls?: readonly AssistantToolCall[];
  readonly status: number;
  readonly outcome: AssistantLogOutcome;
  readonly errorCode?: string | null;
  readonly durationMs: number;
  readonly startedAt: Date;
  readonly completedAt: Date;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: string | null | undefined) => (value && UUID.test(value) ? value : null);

/**
 * The persisted row for one assistant turn: an allow-list, so nothing but
 * metadata can reach the table. The organization is read from the project
 * in the same statement, so a row can't name another organization.
 */
export function assistantRequestRow(input: RecordAssistantRequestInput) {
  const actor = input.actor;
  return {
    requestId: input.requestId,
    projectId: input.projectId,
    surface: input.surface,
    draftId: id(input.draftId),
    threadId: id(input.threadId),
    actorKind: actor.kind,
    actorId: (actor.kind === "member" ? actor.userId : actor.credentialId).slice(0, 128),
    endUserSubjectHash:
      actor.kind === "end-user" ? assistantLogSubjectHash(actor.subjectHash) : null,
    tenantId: input.tenantId?.slice(0, 128) || null,
    model: assistantLogModel(input.model),
    inputTokens: assistantLogCount(input.inputTokens),
    outputTokens: assistantLogCount(input.outputTokens),
    cacheReadTokens: assistantLogCount(input.cacheReadTokens),
    cacheWriteTokens: assistantLogCount(input.cacheWriteTokens),
    modelRequests: assistantLogCount(input.modelRequests),
    toolCalls: assistantLogToolCalls(input.toolCalls ?? []),
    status: Math.max(100, Math.min(599, Math.round(input.status))),
    outcome: input.outcome,
    errorCode: assistantLogCode(input.errorCode),
    durationMs: Math.max(0, Math.min(3_600_000, Math.round(input.durationMs))),
    startedAt: input.startedAt,
    completedAt: input.completedAt,
  };
}
