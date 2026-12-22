import { z } from "zod";

/**
 * The turn record: what one chat turn did, kept as long as its thread
 * so a member can ask "how was this answered" after the fact. The request log's
 * `AssistantTurnTrace` is the metadata-only request log; this is the content
 * store, scoped and deleted like the thread. The UI calls it the trace.
 *
 * One record per turn (its context, recorded once), and an ordered list of
 * events appended as the turn runs and, later, by other routes (outcome
 * events: a chip switch, thumbs, a diagnosis, a fix). Result rows are not
 * copied in: they are in the thread's transcript as the `run_query` tool
 * result, which the pane reads by its tool_use id.
 */

export type TurnRecordSurface = "draft" | "published" | "embed";

/** How a turn ended, as the record says it. */
export type TurnRecordOutcome =
  | "answered"
  | "replied"
  | "refused"
  | "truncated"
  | "limit-reached"
  | "stopped"
  | "timeout"
  | "failed";

/** One record is at most this big (event bodies, as JSON). Past it, events keep only their kind. */
export const MAX_RECORD_BYTES = 512 * 1024;
/** One event body is at most this big; longer strings inside are cut first. */
export const MAX_EVENT_BYTES = 64 * 1024;
/** A recorded string (a tool input's value, a refusal message) is cut to this many characters. */
export const MAX_RECORDED_STRING = 4_000;
/** Rows per result the recorder holds in memory for claim matching (never written). */
export const CLAIM_ROWS_PER_RESULT = 50;

/** A system block, by its role in the prompt and a hash of its text. */
export type PromptBlock = { readonly name: string; readonly hash: string; readonly chars: number };

/** The context, recorded once per turn (see the implementation plan's table). */
export type TurnRecordContext = {
  /** What the member typed (credentials already redacted by the route), and what the chat showed. */
  readonly question?: string;
  readonly displayText?: string;
  readonly mentions?: readonly string[];
  readonly dashboard?: { readonly id: string; readonly title: string };
  /** The member's role in the organisation, for who-could-see-what questions later. */
  readonly role?: string;
  readonly modelChanges?: "draft" | "request";
  readonly allCustomers?: boolean;
  readonly release?: { readonly identity: string; readonly activationRevision: string };
  /** The release's business context: its identity when it has one, and a hash of the profile used. */
  readonly businessContext?: { readonly identity?: string; readonly hash: string };
  /** A hash of the ledger entries in play, and each measure's confidence level. */
  readonly ledger?: {
    readonly hash: string;
    readonly entries: number;
    readonly measures: readonly {
      readonly dataset: string;
      readonly measure: string;
      readonly level: string;
    }[];
  };
  readonly model?: string;
  readonly thinking?: string;
  readonly tools?: readonly string[];
  readonly prompt?: readonly PromptBlock[];
  /** The history the model was sent with this turn. */
  readonly history?: {
    readonly messages: number;
    readonly contextTokens: number;
    readonly compactions: number;
    /** The thread was compacted at the start of this turn. */
    readonly compactedNow?: boolean;
    /** A hash of the compaction summary, when the transcript starts with one. */
    readonly summaryHash?: string;
    /** Earlier turns (by index) whose messages were still in the window. */
    readonly turnsInWindow: readonly number[];
  };
  /** Set when the record passed MAX_RECORD_BYTES and later events lost their bodies. */
  readonly capped?: boolean;
};

/** A query part that came from an earlier turn, not this question. */
export type CarriedFrom = { readonly part: string; readonly turn: number };

/** The kinds the turn itself appends, then the outcome kinds later routes append. */
export const TURN_EVENT_KINDS = [
  "model.request",
  "tool.call",
  "resolver",
  "query.attempt",
  "query.result",
  "interpretation",
  "answer",
  "claims",
  "proposal",
  "metric.request",
  "diagnosis",
  "turn.end",
] as const;

export const OUTCOME_EVENT_KINDS = [
  "chip.switch",
  "change",
  "feedback",
  "flag",
  "fix.previewed",
  "fix.staged",
  "fix.undone",
  "fix.released",
  "dismissed",
] as const;

export type TurnEventKind = (typeof TURN_EVENT_KINDS)[number];
export type OutcomeEventKind = (typeof OUTCOME_EVENT_KINDS)[number];
export type RecordEventKind = TurnEventKind | OutcomeEventKind;

export type ModelRequestBody = {
  readonly index: number;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly stopReason: string | null;
  readonly latencyMs: number;
  readonly creditMicros: number;
  /** The response's provider message id, to find it in provider logs. */
  readonly messageId?: string;
};

export type ToolCallBody = {
  readonly toolUseId: string;
  readonly name: string;
  /** Redacted and cut (see `recordedValue`). */
  readonly input: unknown;
  readonly outcome: "ok" | "error";
  readonly latencyMs: number;
  /** Gateway requests the call made. */
  readonly requestIds: readonly string[];
};

export type QueryAttemptBody = {
  readonly toolUseId: string;
  /** The turn's nth run_query call, from 1. */
  readonly attempt: number;
  readonly display: "answer" | "inspect";
  readonly dataset?: string;
  readonly title?: string;
  readonly query?: unknown;
  readonly outcome: "ok" | "invalid" | "refused" | "failed";
  readonly status?: number;
  readonly category?: string;
  readonly code?: string;
  readonly message?: string;
  readonly path?: string;
  readonly requestId?: string;
  readonly durationMs: number;
  /** Dimensions dropped because `by` already grouped by time. */
  readonly droppedDimensions?: readonly string[];
  /** The failed attempt this one followed, when the one before it failed. */
  readonly retryOf?: string;
};

export type QueryResultBody = {
  readonly toolUseId: string;
  readonly display: "answer" | "inspect";
  readonly dataset: string;
  readonly rowCount: number;
  /** More rows matched than came back (the gateway's page). */
  readonly truncated: boolean;
  readonly columns: readonly string[];
  readonly durationMs: number;
  readonly requestId?: string;
  /** The executor's SQL when it returns it; it doesn't today. */
  readonly sql: string | null;
  /** Rows live in the transcript, as this tool_use id's tool result. */
  readonly rowsIn: "transcript";
};

export type AnswerBody = {
  readonly answerId: string;
  readonly title: string;
  readonly dataset: string;
  readonly query: unknown;
  readonly chart: unknown;
  readonly requestId?: string;
};

/** One number in the reply, and the result cell it came from. */
export type Claim = {
  readonly text: string;
  readonly value: number;
  readonly match?: {
    readonly answerId: string;
    readonly column: string;
    /** The row's dimension values, which identify it. */
    readonly rowKey: Readonly<Record<string, unknown>>;
    readonly value: unknown;
  };
};

export type ClaimsBody = { readonly claims: readonly Claim[]; readonly unmatched: number };

export type TurnEndBody = {
  readonly outcome: TurnRecordOutcome;
  readonly errorCode: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly creditMicros: number;
  readonly durationMs: number;
  readonly modelRequests: number;
  readonly answers: readonly { readonly answerId: string; readonly afterReply?: number }[];
};

/** An event as it is written: its kind, its body, and the answer it is about. */
export type RecordEventInput = {
  readonly kind: RecordEventKind;
  readonly body: Readonly<Record<string, unknown>>;
  readonly answerId?: string | null;
  readonly actorId?: string | null;
  readonly at?: Date;
};

export type StoredRecordEvent = {
  readonly seq: number;
  readonly kind: string;
  readonly answerId: string | null;
  readonly actorId: string | null;
  readonly body: Readonly<Record<string, unknown>>;
  readonly at: string;
};

export type StoredTurnRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly threadId: string | null;
  readonly turnIndex: number;
  readonly surface: TurnRecordSurface;
  readonly actorKind: "member" | "end-user";
  readonly actorId: string;
  readonly assistantRequestId: string | null;
  readonly releaseIdentity: string | null;
  readonly activationRevision: string | null;
  readonly draftId: string | null;
  readonly context: TurnRecordContext;
  readonly outcome: TurnRecordOutcome | null;
  readonly errorCode: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly creditMicros: number;
  readonly durationMs: number | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly events: readonly StoredRecordEvent[];
};

/**
 * Reads are lenient: a record written by an older version, with a field
 * missing or of another shape, still parses, and what it lacks reads as absent.
 */
const contextSchema = z
  .object({
    question: z.string().optional().catch(undefined),
    displayText: z.string().optional().catch(undefined),
    mentions: z.array(z.string()).optional().catch(undefined),
    dashboard: z.object({ id: z.string(), title: z.string() }).optional().catch(undefined),
    role: z.string().optional().catch(undefined),
    modelChanges: z.enum(["draft", "request"]).optional().catch(undefined),
    allCustomers: z.boolean().optional().catch(undefined),
    release: z
      .object({ identity: z.string(), activationRevision: z.string() })
      .optional()
      .catch(undefined),
    businessContext: z
      .object({ identity: z.string().optional(), hash: z.string() })
      .optional()
      .catch(undefined),
    ledger: z
      .object({
        hash: z.string(),
        entries: z.number(),
        measures: z.array(
          z.object({ dataset: z.string(), measure: z.string(), level: z.string() }),
        ),
      })
      .optional()
      .catch(undefined),
    model: z.string().optional().catch(undefined),
    thinking: z.string().optional().catch(undefined),
    tools: z.array(z.string()).optional().catch(undefined),
    prompt: z
      .array(z.object({ name: z.string(), hash: z.string(), chars: z.number() }))
      .optional()
      .catch(undefined),
    history: z
      .object({
        messages: z.number(),
        contextTokens: z.number(),
        compactions: z.number(),
        compactedNow: z.boolean().optional(),
        summaryHash: z.string().optional(),
        turnsInWindow: z.array(z.number()),
      })
      .optional()
      .catch(undefined),
    capped: z.boolean().optional().catch(undefined),
  })
  .catch({});

/** Drops absent fields, so a parsed context compares equal to the one written. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

export function parseRecordContext(value: unknown): TurnRecordContext {
  return defined(contextSchema.parse(value ?? {}) as TurnRecordContext);
}

const bodySchema = z.record(z.string(), z.unknown()).catch({});

export function parseEventBody(value: unknown): Readonly<Record<string, unknown>> {
  return bodySchema.parse(value);
}

const OUTCOMES: ReadonlySet<string> = new Set<TurnRecordOutcome>([
  "answered",
  "replied",
  "refused",
  "truncated",
  "limit-reached",
  "stopped",
  "timeout",
  "failed",
]);

export const parseOutcome = (value: unknown): TurnRecordOutcome | null =>
  typeof value === "string" && OUTCOMES.has(value) ? (value as TurnRecordOutcome) : null;
