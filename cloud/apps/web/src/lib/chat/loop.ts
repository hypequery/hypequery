import type Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessageParam,
  BetaToolResultBlockParam,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { isDeadline } from "./turn-limits";
import { ChatToolError, type ToolOutcome, type ToolUse } from "./tools";
import {
  BETAS,
  THINKING,
  type ChatSetup,
  type LoopEnd,
  type LoopRecorder,
  type TurnEndReason,
} from "./types";
import { toolActivity, toolStep } from "./activity";
import { contextTokensOf, withoutDeclinedPartial } from "./tokens";
import type { SurfaceProfile } from "./surfaces";
import type { MeteredResponse } from "@/lib/billing/ai-credit";
import type { AssistantTurnTrace } from "@/lib/request-logs/assistant-trace";
import type { QueryFailure } from "@hypequery/embed/internal/protocol";

/** Said when the turn's deadline ends it, before the platform would end the request. */
export const TURN_TIMED_OUT =
  "The assistant ran out of time before it finished. Reply to continue.";

/** What the loop yields: the client's events, the tools' events, then the new turns to store. */
export type LoopEvent<ToolEvent> =
  | ToolEvent
  | { readonly type: "text"; readonly delta: string }
  /** What the assistant is doing while no text streams, e.g. "Thinking". */
  | { readonly type: "activity"; readonly label: string }
  /**
   * One finished tool call, for the app's progress list; `answerId`: the answer
   * card it made; `failure`: why a query failed. The embedded chat gets only
   * failed queries' steps.
   */
  | {
      readonly type: "step";
      readonly label: string;
      readonly ok: boolean;
      readonly answerId?: string;
      readonly failure?: QueryFailure;
    }
  /** Tokens the conversation holds in context after the latest request. */
  | { readonly type: "usage"; readonly contextTokens: number }
  /** Informational; the turn still completes with `done`. */
  | { readonly type: "notice"; readonly message: string }
  | { readonly type: "error"; readonly message: string }
  /** After each whole tool round: the turn's messages so far, to store as it runs. */
  | { readonly type: "checkpoint"; readonly messages: BetaMessageParam[] }
  | { readonly type: "done"; readonly messages: BetaMessageParam[] }
  | { readonly type: "end"; readonly reason: TurnEndReason };

type LoopInput<ToolEvent> = {
  readonly client: Pick<Anthropic, "beta">;
  /** The stored conversation, ending with the new user message. */
  readonly messages: readonly BetaMessageParam[];
  /** The model, system prompt and tools, read as the turn starts. */
  readonly setup: () => ChatSetup;
  /** The surface's limits, wording and progress events. */
  readonly surface: SurfaceProfile;
  /** Runs one tool call; a tool this chat doesn't offer is refused, never run. */
  readonly runTool: (use: ToolUse) => Promise<ToolOutcome<ToolEvent>>;
  /** Counts a response against a token cap (embedded chat's per-tenant one); returns the total so far. */
  readonly countTokens?: (usage: BetaUsage) => Promise<number>;
  /** The total `countTokens` returns that ends the turn after its current step, and what to say. */
  readonly tokenLimit?: { readonly tokens: number; readonly notice: string };
  /**
   * Records each response's provider cost as AI credit, aborted and
   * failed streams included. Must not throw (`creditMeter` logs instead).
   */
  readonly meter?: (response: MeteredResponse) => Promise<void>;
  /**
   * The turn's request-log entry: model, token counts, tool names and
   * outcomes, and how the turn ended. Never given the prompt, the reply or
   * tool inputs and results. Independent of `meter`: both see every response.
   */
  readonly trace?: AssistantTurnTrace;
  /**
   * The turn record: every model request and tool call, with content.
   * Its methods never throw; the caller writes it at checkpoints.
   */
  readonly recorder?: LoopRecorder;
  /**
   * Ends the turn: a Stop, or a deadline (`AbortSignal.timeout`, alone or in
   * `AbortSignal.any`), which the turn tells apart by the signal's reason.
   */
  readonly signal?: AbortSignal;
};

/**
 * The streaming tool loop every assistant chat runs on: the app's draft and
 * Production chats and the embedded chat. The caller gives it the surface's
 * model, prompt and tools (`setup`), how its tools run (`runTool`) and its
 * limits, wording and progress events (`surface`). Yields what happens as it
 * happens, then the new turns for the caller to store (`done`). On refusal,
 * truncation, failure or a deadline it says why with an error, and has nothing
 * to store; stopped, it says nothing. Whatever happened, the last event is
 * `end`, exactly once, with the reason.
 */
export async function* runChatLoop<ToolEvent extends { readonly type: string }>(
  input: LoopInput<ToolEvent>,
): AsyncGenerator<LoopEvent<ToolEvent>> {
  const reason = yield* loop(input);
  yield { type: "end", reason };
}

async function* loop<ToolEvent extends { readonly type: string }>(
  input: LoopInput<ToolEvent>,
): AsyncGenerator<LoopEvent<ToolEvent>, TurnEndReason> {
  const { tokenLimit, surface } = input;
  const { model, system, tools } = input.setup();
  const { trace, recorder } = input;
  trace?.setModel(model);
  recorder?.setup({ model, system, tools, thinking: THINKING.type });
  /** Ends both the request log and the record, the first reason winning in each. */
  const ended = (
    outcome: Parameters<AssistantTurnTrace["end"]>[0],
    reason: LoopEnd,
    code?: string,
  ) => {
    if (code === undefined) trace?.end(outcome);
    else trace?.end(outcome, code);
    recorder?.loopEnd(reason, code ?? null);
  };
  const toolNames = new Set(tools.map((tool) => tool.name));
  const appended: BetaMessageParam[] = [];

  try {
    for (let iteration = 0; iteration < surface.maxIterations; iteration++) {
      const stream = input.client.beta.messages.stream(
        {
          model,
          max_tokens: surface.maxTokens,
          // Refusals are retried server-side on Anthropic's recommended model.
          betas: BETAS,
          fallbacks: "default",
          thinking: THINKING,
          output_config: { effort: "medium" },
          tool_choice: { type: "auto" },
          tools,
          system,
          // Caches the growing conversation as well as the system prompt.
          cache_control: { type: "ephemeral" },
          messages: [...input.messages, ...appended],
        },
        { signal: input.signal },
      );
      let message: Awaited<ReturnType<typeof stream.finalMessage>> | undefined;
      let tokensCounted = Number.NEGATIVE_INFINITY;
      const requestStarted = Date.now();
      try {
        yield { type: "activity", label: "Thinking" };
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            yield { type: "text", delta: event.delta.text };
          } else if (event.type === "content_block_start") {
            const block = event.content_block;
            if (block.type === "tool_use") {
              yield { type: "activity", label: surface.toolLabel(block.name) };
            } else if (block.type === "thinking" || block.type === "redacted_thinking") {
              yield { type: "activity", label: "Thinking" };
            }
          }
        }
        message = await stream.finalMessage();
        if (surface.progress)
          yield { type: "usage", contextTokens: contextTokensOf(message.usage) };
      } finally {
        // Count aborted and failed streams too; message_start already carries input usage.
        const usage = message?.usage ?? stream.currentMessage?.usage;
        const id = message?.id ?? stream.currentMessage?.id;
        if (usage) trace?.addUsage(usage);
        if (usage)
          recorder?.modelRequest({
            model,
            usage,
            stopReason: message?.stop_reason ?? null,
            latencyMs: Date.now() - requestStarted,
            ...(id ? { messageId: id } : {}),
          });
        // Metering never fails a turn, whatever meter the caller gives.
        if (usage && input.meter)
          await input.meter({ ...(id ? { id } : {}), model, usage }).catch(() => undefined);
        if (usage && input.countTokens) tokensCounted = await input.countTokens(usage);
      }

      if (message.stop_reason === "refusal") {
        ended("refused", "refused", "model-refusal");
        yield { type: "error", message: surface.wording.refusal };
        return "error";
      }
      if (message.stop_reason === "max_tokens") {
        ended("truncated", "truncated", "max-tokens");
        yield { type: "error", message: surface.wording.tooLong };
        return "error";
      }

      const content = withoutDeclinedPartial(message.content);
      // An empty assistant turn can't be replayed; end the turn without it.
      if (content.length === 0) break;
      appended.push({ role: "assistant", content });
      const toolUses = content.filter((block) => block.type === "tool_use");
      if (message.stop_reason !== "tool_use" || toolUses.length === 0) break;

      const results: BetaToolResultBlockParam[] = [];
      for (const use of toolUses) {
        if (surface.progress) yield { type: "activity", label: toolActivity(use.name, use.input) };
        const toolStarted = Date.now();
        const outcome = await input.runTool(use);
        recorder?.toolCall({
          toolUseId: use.id,
          name: use.name,
          input: use.input,
          isError: outcome.isError,
          latencyMs: Date.now() - toolStarted,
        });
        // Request IDs the tool's queries made reach the trace through `tracedRunQuery`.
        trace?.addToolCall({
          name: toolNames.has(use.name) ? use.name : "unknown-tool",
          outcome: outcome.isError ? "error" : "ok",
          requestIds: [],
        });
        for (const event of outcome.events) yield event;
        // A failed query's step says why on every surface, the embedded chat's too.
        const { failure } = outcome;
        const step =
          surface.progress || failure ? toolStep(use.name, use.input, !outcome.isError) : null;
        const answered = outcome.events.some((event) => event.type === "answer");
        if (step)
          yield {
            type: "step",
            label: step,
            ok: !outcome.isError,
            ...(answered ? { answerId: use.id } : {}),
            ...(failure ? { failure } : {}),
          };
        results.push({
          type: "tool_result",
          tool_use_id: use.id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        });
      }
      appended.push({ role: "user", content: results });
      yield { type: "checkpoint", messages: [...appended] };

      if (tokenLimit && tokensCounted >= tokenLimit.tokens) {
        ended("limit-reached", "limit-reached", "token-limit");
        yield { type: "notice", message: tokenLimit.notice };
        break;
      }
      if (iteration === surface.maxIterations - 1) {
        yield { type: "notice", message: surface.wording.paused };
      }
    }
    ended("success", "success");
    yield { type: "done", messages: appended };
    return "done";
  } catch (error) {
    if (input.signal?.aborted) {
      // The deadline, not the member: say so, as the turn is stored as failed.
      if (isDeadline(input.signal)) {
        ended("failed", "timeout", "turn-timeout");
        yield { type: "error", message: TURN_TIMED_OUT };
        return "timeout";
      }
      // Stopped by the user: nobody is listening for an error.
      ended("cancelled", "stopped", "stopped");
      return "stopped";
    }
    if (error instanceof ChatToolError) {
      ended("failed", "failed", "tool-failed");
      yield { type: "error", message: error.message };
      return "error";
    }
    ended("failed", "failed", "assistant-failed");
    surface.logFailure(error);
    yield { type: "error", message: "The assistant could not respond. Try again." };
    return "error";
  }
}
