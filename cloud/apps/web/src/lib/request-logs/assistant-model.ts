/**
 * Assistant request history: one row per app chat or embedded chat
 * turn, beside the gateway's data requests. A row says who asked, on which
 * surface, which model answered, what it cost in tokens, which tools ran and
 * how they ended, and which data requests those tools made. It never holds
 * the prompt, the model's reply, tool arguments or result rows: those have no
 * field here, and every free-text input is checked against a closed shape.
 */

export const ASSISTANT_LOG_SURFACES = ["cloud-chat", "embedded-chat"] as const;
export type AssistantLogSurface = (typeof ASSISTANT_LOG_SURFACES)[number];

/**
 * How a turn ended.
 * - `success`: the model finished its reply (a paused, step-capped turn too).
 * - `limit-reached`: a token cap stopped the turn after a step; the reply so far was kept.
 * - `rejected`: refused before the model ran (daily or monthly limits, a busy or full thread).
 * - `refused`: the model declined to answer.
 * - `truncated`: the reply hit the output limit.
 * - `cancelled`: the caller went away.
 * - `failed`: anything else; `errorCode` says what.
 */
export const ASSISTANT_LOG_OUTCOMES = [
  "success",
  "limit-reached",
  "rejected",
  "refused",
  "truncated",
  "cancelled",
  "failed",
] as const;
export type AssistantLogOutcome = (typeof ASSISTANT_LOG_OUTCOMES)[number];

export type AssistantToolCall = {
  /** One of the surface's own tool names, or `unknown-tool`: never text the model made up. */
  readonly name: string;
  readonly outcome: "ok" | "error";
  /** Gateway request IDs the tool's data requests were logged under. */
  readonly requestIds: readonly string[];
};

export type AssistantActor =
  | { readonly kind: "member"; readonly userId: string }
  | {
      readonly kind: "end-user";
      /** The minting credential the end user's token acted under. */
      readonly credentialId: string;
      /** `usageSubjectHash`: the ledger's pseudonym, never the subject. */
      readonly subjectHash: string;
    };

export type AssistantLogEntry = {
  readonly requestId: string;
  readonly surface: AssistantLogSurface;
  readonly draftId: string | null;
  readonly threadId: string | null;
  readonly actorKind: "member" | "end-user";
  readonly actorLabel: string;
  readonly endUserSubjectHash: string | null;
  readonly tenantId: string | null;
  readonly model: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly modelRequests: number;
  readonly toolCalls: readonly AssistantToolCall[];
  readonly status: number;
  readonly outcome: AssistantLogOutcome;
  readonly errorCode: string | null;
  readonly durationMs: number;
  readonly startedAt: string;
  readonly completedAt: string | null;
};

export const MAX_LOGGED_TOOL_CALLS = 32;
export const MAX_LINKED_REQUESTS_PER_TOOL = 8;

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MODEL = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const SUBJECT_HASH = /^[0-9a-f]{64}$/;

/** A closed code, or null: an error message never reaches history. */
export function assistantLogCode(value: string | null | undefined): string | null {
  return value && CODE.test(value) ? value : null;
}

export function assistantLogModel(value: string | null | undefined): string | null {
  return value && MODEL.test(value) ? value : null;
}

export function assistantLogSubjectHash(value: string | null | undefined): string | null {
  return value && SUBJECT_HASH.test(value) ? value : null;
}

/** Tool calls as they may be stored: known shapes only, bounded. */
export function assistantLogToolCalls(calls: readonly AssistantToolCall[]): AssistantToolCall[] {
  return calls.slice(0, MAX_LOGGED_TOOL_CALLS).map((call) => ({
    name: TOOL_NAME.test(call.name) ? call.name : "unknown-tool",
    outcome: call.outcome === "ok" ? "ok" : "error",
    requestIds: call.requestIds
      .filter((id) => REQUEST_ID.test(id))
      .slice(0, MAX_LINKED_REQUESTS_PER_TOOL),
  }));
}

export function assistantLogCount(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(2_147_483_647, Math.round(value)));
}

/** Outcomes counted as errors: the turn didn't answer. */
export const ASSISTANT_LOG_ERROR_OUTCOMES = [
  "rejected",
  "refused",
  "truncated",
  "cancelled",
  "failed",
] as const satisfies readonly AssistantLogOutcome[];

export function isAssistantLogError(outcome: AssistantLogOutcome) {
  return (ASSISTANT_LOG_ERROR_OUTCOMES as readonly string[]).includes(outcome);
}
