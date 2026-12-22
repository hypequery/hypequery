import type { AssistantLogOutcome, AssistantToolCall } from "./assistant-model";

/** The token counts of one model response, as the Anthropic SDK reports them. */
export type AssistantUsage = {
  readonly input_tokens?: number | null;
  readonly output_tokens?: number | null;
  readonly cache_read_input_tokens?: number | null;
  readonly cache_creation_input_tokens?: number | null;
};

/**
 * What one assistant turn did, collected as it runs. The chat loop
 * fills it in; the request log reads it once the turn ends. Only counts,
 * closed names and codes go in: the methods take nothing else.
 */
export interface AssistantTurnTrace {
  setModel(model: string): void;
  addUsage(usage: AssistantUsage): void;
  /** A data request a tool call is making; the next `addToolCall` carries it. */
  linkRequest(requestId: string): void;
  /** One finished tool call, with the requests linked since the previous one. */
  addToolCall(call: AssistantToolCall): void;
  /** The first outcome set wins; later ones (an abort after a refusal) are ignored. */
  end(outcome: AssistantLogOutcome, errorCode?: string | null): void;
  /** Overrides the outcome, for a failure after the model finished (a save that lost a race). */
  fail(errorCode: string): void;
  snapshot(): AssistantTurnSnapshot;
}

export type AssistantTurnSnapshot = {
  readonly model: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly modelRequests: number;
  readonly toolCalls: readonly AssistantToolCall[];
  readonly outcome: AssistantLogOutcome | null;
  readonly errorCode: string | null;
};

const count = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

export function createAssistantTurnTrace(): AssistantTurnTrace {
  let model: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let modelRequests = 0;
  const toolCalls: AssistantToolCall[] = [];
  let linked: string[] = [];
  let outcome: AssistantLogOutcome | null = null;
  let errorCode: string | null = null;

  return {
    setModel(next) {
      model = next;
    },
    addUsage(usage) {
      modelRequests += 1;
      inputTokens += count(usage.input_tokens);
      outputTokens += count(usage.output_tokens);
      cacheReadTokens += count(usage.cache_read_input_tokens);
      cacheWriteTokens += count(usage.cache_creation_input_tokens);
    },
    linkRequest(requestId) {
      linked.push(requestId);
    },
    addToolCall(call) {
      toolCalls.push({
        name: call.name,
        outcome: call.outcome,
        requestIds: [...call.requestIds, ...linked],
      });
      linked = [];
    },
    end(next, code) {
      if (outcome !== null) return;
      outcome = next;
      errorCode = code ?? null;
    },
    fail(code) {
      outcome = "failed";
      errorCode = code;
    },
    snapshot() {
      return Object.freeze({
        model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        modelRequests,
        toolCalls: Object.freeze([...toolCalls]),
        outcome,
        errorCode,
      });
    },
  };
}

/**
 * `runQuery` that links each query's gateway request ID to the tool call
 * making it, so the turn's log entry points at the data requests it made.
 */
export function tracedRunQuery<
  Args extends unknown[],
  Outcome extends { readonly requestId?: string },
>(
  runQuery: (...args: Args) => Promise<Outcome>,
  trace: AssistantTurnTrace | undefined,
): (...args: Args) => Promise<Outcome> {
  if (!trace) return runQuery;
  return async (...args) => {
    const outcome = await runQuery(...args);
    if (outcome.requestId) trace.linkRequest(outcome.requestId);
    return outcome;
  };
}
