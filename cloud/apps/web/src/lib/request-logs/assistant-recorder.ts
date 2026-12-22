import { randomUUID } from "node:crypto";

import type { AssistantActor, AssistantLogSurface } from "./assistant-model";
import { createAssistantTurnTrace, type AssistantTurnTrace } from "./assistant-trace";
import type { RecordAssistantRequestInput } from "./assistant-row";
import type { TurnEndReason } from "@hypequery/embed/internal/protocol";
import { withRequestLogDeadline } from "./deadline";

export type AssistantRequestStart = {
  readonly projectId: string;
  readonly surface: AssistantLogSurface;
  readonly actor: AssistantActor;
  readonly tenantId?: string | null;
  readonly draftId?: string | null;
  readonly threadId?: string | null;
};

/**
 * One assistant turn's request-log entry, started once the caller is
 * authenticated. The chat loop fills `trace`; the route ends the entry with
 * `reject` (refused before the model ran) or `finish` (the turn ended,
 * however it ended). Both are idempotent, and both are best-effort: a log
 * write that fails or misses its deadline never changes what the caller gets.
 */
export interface AssistantRequestLog {
  readonly requestId: string;
  readonly trace: AssistantTurnTrace;
  /** The thread, once known (a new Published chat creates one). */
  setThread(threadId: string): void;
  reject(response: Response, errorCode: string): Promise<Response>;
  finish(options?: { readonly status?: number; readonly cancelled?: boolean }): Promise<void>;
}

export interface AssistantRecorderDependencies {
  readonly now?: () => Date;
  readonly write?: (input: RecordAssistantRequestInput) => Promise<void>;
}

async function defaultWrite(input: RecordAssistantRequestInput) {
  const { recordAssistantRequest } = await import("./assistant-store");
  await recordAssistantRequest(input);
}

export function startAssistantRequestLog(
  start: AssistantRequestStart,
  dependencies: AssistantRecorderDependencies = {},
): AssistantRequestLog {
  const now = dependencies.now ?? (() => new Date());
  const write = dependencies.write ?? defaultWrite;
  const requestId = randomUUID();
  const trace = createAssistantTurnTrace();
  const startedAt = now();
  let threadId = start.threadId ?? null;
  let done = false;

  async function persist(status: number, fallback: "success" | "cancelled") {
    if (done) return;
    done = true;
    const snapshot = trace.snapshot();
    const completedAt = now();
    try {
      await withRequestLogDeadline(
        write({
          requestId,
          projectId: start.projectId,
          surface: start.surface,
          draftId: start.draftId ?? null,
          threadId,
          actor: start.actor,
          tenantId: start.tenantId ?? null,
          model: snapshot.model,
          inputTokens: snapshot.inputTokens,
          outputTokens: snapshot.outputTokens,
          cacheReadTokens: snapshot.cacheReadTokens,
          cacheWriteTokens: snapshot.cacheWriteTokens,
          modelRequests: snapshot.modelRequests,
          toolCalls: snapshot.toolCalls,
          status,
          outcome: snapshot.outcome ?? fallback,
          errorCode: snapshot.outcome
            ? snapshot.errorCode
            : fallback === "cancelled"
              ? "client-disconnected"
              : null,
          durationMs: completedAt.getTime() - startedAt.getTime(),
          startedAt,
          completedAt,
        }),
      );
    } catch {
      // Best-effort history: say so without any of the turn's content.
      console.error("Assistant request log failed.", {
        event: "assistant_request_record_dropped",
        metric: "assistant_request_log_dropped_total",
        value: 1,
        requestId,
        surface: start.surface,
      });
    }
  }

  return {
    requestId,
    trace,
    setThread(next) {
      threadId = next;
    },
    async reject(response, errorCode) {
      trace.end("rejected", errorCode);
      await persist(response.status, "success");
      return response;
    },
    async finish(options = {}) {
      await persist(options.status ?? 200, options.cancelled ? "cancelled" : "success");
    },
  };
}

/**
 * A supervised turn's events (`superviseTurn`), passed through unchanged,
 * that end `log` once the turn ends, however it ends: by its last `end`
 * event, which says whether it was stopped, timed out or failed to store.
 */
export async function* loggedTurn<Event>(
  events: AsyncIterable<Event>,
  log: AssistantRequestLog,
): AsyncGenerator<Event> {
  let reason: TurnEndReason | undefined;
  let threw = false;
  try {
    for await (const event of events) {
      if (isEnd(event)) reason = event.reason;
      yield event;
    }
  } catch (error) {
    threw = true;
    throw error;
  } finally {
    const { outcome } = log.trace.snapshot();
    if (reason === "stopped") log.trace.end("cancelled", "stopped");
    else if (reason === "timeout") log.trace.end("failed", "turn-timeout");
    // The model finished (or never ran) but the turn wasn't stored.
    else if ((threw || reason === "error") && (outcome === null || outcome === "success"))
      log.trace.fail("turn-failed");
    await log.finish({ cancelled: reason === undefined && !threw });
  }
}

function isEnd(event: unknown): event is { readonly type: "end"; readonly reason: TurnEndReason } {
  return (
    typeof event === "object" &&
    event !== null &&
    (event as { type?: unknown }).type === "end" &&
    typeof (event as { reason?: unknown }).reason === "string"
  );
}
