import { randomUUID } from "node:crypto";

import { responseCost, type ResponseUsage } from "@/lib/billing/ai-credit";
import type { QueryObservation } from "@/lib/analyses/run-query";
import { matchClaims, type ClaimSource } from "./claims";
import {
  CLAIM_ROWS_PER_RESULT,
  MAX_RECORD_BYTES,
  type QueryAttemptBody,
  type RecordEventKind,
  type TurnRecordContext,
  type TurnRecordOutcome,
  type TurnRecordSurface,
} from "./model";
import { bodyBytes, boundedBody, recordedValue } from "./values";
import { promptBlocks } from "./prompt";
import type { LoopEnd, LoopRecorder } from "@/lib/chat/types";

/** Who a turn ran for, as the request log names them. */
export type TurnRecordActor =
  | { readonly kind: "member"; readonly userId: string }
  | { readonly kind: "end-user"; readonly credentialId: string; readonly subjectHash: string };

/** What the route knows when the turn starts. */
export type TurnRecordStart = {
  readonly projectId: string;
  readonly surface: TurnRecordSurface;
  readonly actor: TurnRecordActor;
  readonly tenantId?: string | null;
  /** The request log's entry for the same turn, so Logs and the record link both ways. */
  readonly assistantRequestId?: string | null;
  readonly draftId?: string | null;
  readonly release?: { readonly identity: string; readonly activationRevision: string } | null;
  readonly context?: TurnRecordContext;
};

/** Where the turn sits, known once its thread is. */
export type TurnRecordPlace = {
  readonly threadId?: string;
  readonly embedThreadId?: string;
  readonly turnIndex: number;
};

export type RecordRow = TurnRecordStart &
  TurnRecordPlace & { readonly id: string; readonly startedAt: Date };

export type EventRow = {
  readonly seq: number;
  readonly kind: RecordEventKind;
  readonly answerId: string | null;
  readonly actorId: string | null;
  readonly body: Record<string, unknown>;
  readonly at: Date;
};

export type RecordTotals = {
  readonly context: TurnRecordContext;
  readonly outcome: TurnRecordOutcome;
  readonly errorCode: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly creditMicros: number;
  readonly durationMs: number;
  readonly completedAt: Date;
};

/** Where records are written; `store.ts` in the app, a fake in tests. */
export type TurnRecordSink = {
  insertRecord(row: RecordRow): Promise<void>;
  /** Idempotent: an event already written (same record and seq) is skipped. */
  insertEvents(recordId: string, events: readonly EventRow[]): Promise<void>;
  finishRecord(recordId: string, totals: RecordTotals): Promise<void>;
};

/** A model response as the loop saw it. */
export type ModelResponse = {
  readonly model: string;
  readonly usage: ResponseUsage;
  readonly stopReason: string | null;
  readonly latencyMs: number;
  readonly messageId?: string;
};

export type ToolCall = {
  readonly toolUseId: string;
  readonly name: string;
  readonly input: unknown;
  readonly isError: boolean;
  readonly latencyMs: number;
};

/** The loop's own end, before the turn is stored. */
export type { LoopEnd };

/**
 * What the chat loop and the tools call as a turn runs. Every method is
 * synchronous and never throws: recording never changes what the turn does.
 * Writes happen in `flush` and `end`, which log a failure and resolve.
 */
export interface TurnRecorder extends LoopRecorder {
  readonly id: string;
  /** The thread and the turn's index in it; nothing is written before this. */
  begin(place: TurnRecordPlace, context?: TurnRecordContext): void;
  addContext(context: TurnRecordContext): void;
  /** The model, system prompt and tools the loop sends, once per turn. */
  setup(setup: {
    readonly model: string;
    readonly system: readonly { readonly text: string }[] | string;
    readonly tools: readonly { readonly name: string }[];
    readonly thinking?: string;
  }): void;
  modelRequest(response: ModelResponse): void;
  toolCall(call: ToolCall): void;
  /** `run_query`'s observer: the attempt, its result and the answer it made. */
  observeQuery(observation: QueryObservation): void;
  event(kind: RecordEventKind, body: Record<string, unknown>, answerId?: string | null): void;
  loopEnd(reason: LoopEnd, errorCode?: string | null): void;
  /** A failure after the model finished (a save that lost a race); overrides the outcome. */
  fail(errorCode: string): void;
  flush(): Promise<void>;
  /** Matches claims in the reply, appends `turn.end`, writes the rest and the totals. */
  end(input?: {
    readonly replyText?: string;
    readonly answers?: readonly { readonly answerId: string; readonly afterReply?: number }[];
    /** How the turn ended as stored, when the loop's view isn't it (Stop, a lost claim). */
    readonly reason?: LoopEnd;
    readonly errorCode?: string | null;
  }): Promise<void>;
}

async function defaultSink(): Promise<TurnRecordSink> {
  return await import("./store");
}

function logDropped(recordId: string, step: string, error: unknown) {
  // Best effort: say so without any of the turn's content.
  console.error("Chat turn record write failed.", {
    event: "chat_turn_record_dropped",
    metric: "chat_turn_record_dropped_total",
    value: 1,
    recordId,
    step,
    name: (error as Error | undefined)?.name,
  });
}

const tokens = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const errorOutcome = (code: string | null): TurnRecordOutcome =>
  code === "turn-timeout" ? "timeout" : "failed";

export function createTurnRecorder(
  start: TurnRecordStart,
  dependencies: { readonly sink?: TurnRecordSink; readonly now?: () => Date } = {},
): TurnRecorder {
  const now = dependencies.now ?? (() => new Date());
  const id = randomUUID();
  const startedAt = now();
  let place: TurnRecordPlace | null = null;
  let context: TurnRecordContext = { ...(start.context ?? {}) };
  let inserted = false;
  let finished = false;
  const pending: EventRow[] = [];
  let seq = 0;
  let recordBytes = 0;
  let modelRequests = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let creditMicros = 0;
  let loopReason: LoopEnd | null = null;
  let loopCode: string | null = null;
  let failedCode: string | null = null;
  let attempts = 0;
  let lastFailedAttempt: string | null = null;
  const answered: string[] = [];
  const claimSources: ClaimSource[] = [];
  const requestIdsByTool = new Map<string, string[]>();
  let chain: Promise<void> = Promise.resolve();
  let sink: Promise<TurnRecordSink> | null = dependencies.sink
    ? Promise.resolve(dependencies.sink)
    : null;
  const sinkOf = () => (sink ??= defaultSink());

  function push(
    kind: RecordEventKind,
    body: Record<string, unknown>,
    answerId: string | null = null,
  ) {
    if (finished) return;
    try {
      let bounded = boundedBody(body);
      const size = bodyBytes(bounded);
      if (recordBytes + size > MAX_RECORD_BYTES) {
        // Past the record's cap the event keeps its place and kind, not its content.
        bounded = { dropped: true, bytes: size };
        context = { ...context, capped: true };
      } else recordBytes += size;
      seq += 1;
      pending.push({ seq, kind, answerId, actorId: null, body: bounded, at: now() });
    } catch (error) {
      logDropped(id, "event", error);
    }
  }

  async function write() {
    if (!place || pending.length === 0) return;
    const target = await sinkOf();
    if (!inserted) {
      await target.insertRecord({ ...start, ...place, id, startedAt, context });
      inserted = true;
    }
    const batch = pending.slice();
    await target.insertEvents(id, batch);
    pending.splice(0, batch.length);
  }

  function flush() {
    chain = chain.then(write).catch((error) => logDropped(id, "flush", error));
    return chain;
  }

  function outcome(): TurnRecordOutcome {
    if (failedCode) return errorOutcome(failedCode);
    switch (loopReason) {
      case null:
      case "success":
        return answered.length ? "answered" : "replied";
      case "failed":
        return errorOutcome(loopCode);
      default:
        return loopReason;
    }
  }

  return {
    id,
    begin(next, extra) {
      place = next;
      if (extra) context = { ...context, ...extra };
    },
    addContext(extra) {
      context = { ...context, ...extra };
    },
    setup(setup) {
      try {
        context = {
          ...context,
          model: setup.model,
          ...(setup.thinking ? { thinking: setup.thinking } : {}),
          tools: setup.tools.map((tool) => tool.name),
          prompt: promptBlocks(setup.system),
        };
      } catch (error) {
        logDropped(id, "setup", error);
      }
    },
    modelRequest(response) {
      modelRequests += 1;
      const usage = response.usage;
      let credit = 0;
      try {
        credit = responseCost(response.model, usage).costMicros;
      } catch {
        credit = 0;
      }
      inputTokens += tokens(usage.input_tokens);
      outputTokens += tokens(usage.output_tokens);
      creditMicros += credit;
      push("model.request", {
        index: modelRequests,
        model: response.model,
        inputTokens: tokens(usage.input_tokens),
        outputTokens: tokens(usage.output_tokens),
        cacheReadTokens: tokens(usage.cache_read_input_tokens),
        cacheWriteTokens: tokens(usage.cache_creation_input_tokens),
        stopReason: response.stopReason,
        latencyMs: Math.max(0, Math.round(response.latencyMs)),
        creditMicros: credit,
        ...(response.messageId ? { messageId: response.messageId } : {}),
      });
    },
    toolCall(call) {
      const input = recordedValue(call.input);
      push(
        "tool.call",
        {
          toolUseId: call.toolUseId,
          name: call.name,
          input,
          outcome: call.isError ? "error" : "ok",
          latencyMs: Math.max(0, Math.round(call.latencyMs)),
          requestIds: requestIdsByTool.get(call.toolUseId) ?? [],
        },
        call.name === "run_query" && answered.includes(call.toolUseId) ? call.toolUseId : null,
      );
      if (call.isError) return;
      if (call.name === "propose_draft") push("proposal", { input });
      else if (call.name === "request_metric") push("metric.request", { input });
    },
    observeQuery(observation) {
      try {
        attempts += 1;
        const result = observation.outcome;
        const outcomeKind: QueryAttemptBody["outcome"] = observation.invalid
          ? "invalid"
          : !result
            ? "failed"
            : result.ok
              ? "ok"
              : result.status >= 500 && result.category !== "input-invalid"
                ? "failed"
                : "refused";
        if (result?.requestId)
          requestIdsByTool.set(observation.toolUseId, [
            ...(requestIdsByTool.get(observation.toolUseId) ?? []),
            result.requestId,
          ]);
        const failure = result && !result.ok ? result : null;
        push("query.attempt", {
          toolUseId: observation.toolUseId,
          attempt: attempts,
          display: observation.display,
          ...(observation.dataset ? { dataset: observation.dataset } : {}),
          ...(observation.title ? { title: recordedValue(observation.title) } : {}),
          ...(observation.query ? { query: recordedValue(observation.query) } : {}),
          outcome: outcomeKind,
          ...(observation.invalid ? { message: recordedValue(observation.invalid) } : {}),
          ...(failure
            ? {
                status: failure.status,
                message: recordedValue(failure.message),
                ...(failure.category ? { category: failure.category } : {}),
                ...(failure.code ? { code: failure.code } : {}),
                ...(failure.path ? { path: failure.path } : {}),
              }
            : {}),
          ...(result?.requestId ? { requestId: result.requestId } : {}),
          durationMs: observation.durationMs,
          ...(observation.droppedDimensions?.length
            ? { droppedDimensions: observation.droppedDimensions }
            : {}),
          ...(lastFailedAttempt ? { retryOf: lastFailedAttempt } : {}),
        });
        lastFailedAttempt = outcomeKind === "ok" ? null : observation.toolUseId;
        // An answer always says how it read the question, absent included.
        if (observation.interpretation !== undefined || observation.answer) {
          const check = observation.interpretationCheck ?? {
            status: observation.interpretation === undefined ? "absent" : "valid",
          };
          push(
            "interpretation",
            {
              toolUseId: observation.toolUseId,
              status: check.status,
              ...(check.unknownCandidates?.length
                ? { unknownCandidates: check.unknownCandidates }
                : {}),
              ...(observation.interpretation === undefined
                ? {}
                : { interpretation: recordedValue(observation.interpretation) }),
            },
            observation.answer ? observation.toolUseId : null,
          );
        }
        if (!result?.ok || !observation.dataset) return;
        const answerId = observation.answer ? observation.toolUseId : null;
        push(
          "query.result",
          {
            toolUseId: observation.toolUseId,
            display: observation.display,
            dataset: observation.dataset,
            rowCount: result.rows.length,
            truncated: Boolean(result.page?.hasMore),
            ...(result.page ? { page: result.page } : {}),
            columns: Object.keys(result.rows[0] ?? {}),
            durationMs: observation.durationMs,
            ...(result.requestId ? { requestId: result.requestId } : {}),
            // The executor doesn't return compiled SQL yet.
            sql: null,
            rowsIn: "transcript",
          },
          answerId,
        );
        const query = observation.query;
        claimSources.push({
          answerId: observation.toolUseId,
          keyColumns: [...(query?.dimensions ?? []), ...(query?.by ? ["period"] : [])],
          rows: result.rows.slice(0, CLAIM_ROWS_PER_RESULT),
        });
        if (observation.answer) {
          answered.push(observation.toolUseId);
          push(
            "answer",
            {
              answerId: observation.toolUseId,
              title: recordedValue(observation.answer.title),
              dataset: observation.answer.dataset,
              query: recordedValue(observation.answer.query),
              chart: recordedValue(observation.answer.chart),
              ...(observation.answer.requestId ? { requestId: observation.answer.requestId } : {}),
            },
            observation.toolUseId,
          );
        }
      } catch (error) {
        logDropped(id, "query", error);
      }
    },
    event(kind, body, answerId = null) {
      push(kind, body, answerId);
    },
    loopEnd(reason, code) {
      if (loopReason !== null) return;
      loopReason = reason;
      loopCode = code ?? null;
    },
    fail(code) {
      failedCode = code;
    },
    flush,
    async end(input = {}) {
      if (finished) return;
      if (input.reason) {
        // How the turn was stored wins over how the loop ended (Stop after a reply).
        if (input.reason === "stopped" || input.reason === "timeout") loopReason = input.reason;
        // A turn that wasn't stored failed, unless the loop already said how (a timeout).
        else if (input.reason === "failed") {
          if (loopReason === null || loopReason === "success")
            failedCode ??= input.errorCode ?? "turn-failed";
        } else loopReason ??= input.reason;
      }
      try {
        if (input.replyText && claimSources.length) {
          // Answers before inspect queries: an answer's number is what the member sees.
          const ordered = [
            ...claimSources.filter((source) => answered.includes(source.answerId)),
            ...claimSources.filter((source) => !answered.includes(source.answerId)),
          ];
          const { claims, unmatched } = matchClaims(input.replyText, ordered);
          if (claims.length) push("claims", { claims, unmatched });
        }
      } catch (error) {
        logDropped(id, "claims", error);
      }
      const final = outcome();
      const errorCode = failedCode ?? loopCode ?? input.errorCode ?? null;
      const completedAt = now();
      const durationMs = completedAt.getTime() - startedAt.getTime();
      push("turn.end", {
        outcome: final,
        errorCode,
        inputTokens,
        outputTokens,
        creditMicros,
        durationMs,
        modelRequests,
        answers: (
          input.answers ??
          answered.map((answerId): { answerId: string; afterReply?: number } => ({ answerId }))
        ).map((answer) => ({
          answerId: answer.answerId,
          ...(answer.afterReply === undefined ? {} : { afterReply: answer.afterReply }),
        })),
      });
      finished = true;
      await flush();
      if (!place) return;
      chain = chain
        .then(async () => {
          if (!inserted) return;
          await (
            await sinkOf()
          ).finishRecord(id, {
            context,
            outcome: final,
            errorCode,
            inputTokens,
            outputTokens,
            creditMicros,
            durationMs,
            completedAt,
          });
        })
        .catch((error) => logDropped(id, "finish", error));
      await chain;
    },
  };
}
