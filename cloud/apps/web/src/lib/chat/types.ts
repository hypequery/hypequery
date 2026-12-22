import type {
  BetaTextBlockParam,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { TurnEndReason } from "@hypequery/embed/internal/protocol";
import type { ChatTool } from "./tools";

export type { TurnEndReason };

export const MAX_CHAT_ITERATIONS = 8;
// Server-side refusal fallback, thinking binding controls, on-demand compaction.
export const BETAS = [
  "server-side-fallback-2026-07-01",
  "thinking-binding-controls-2026-08-01",
  "compact-2026-09-04",
];
// Opus 5.5 always thinks. A rescan or a memory change alters the system
// prompt; drop earlier thinking blocks then instead of failing the request.
export const THINKING = {
  type: "adaptive",
  block_binding: { prefix_mismatch_behavior: "drop_block" },
} as const;

/** What a chat sends with every request: the model, its system prompt and its tools. */
export type ChatSetup = {
  readonly model: string;
  readonly system: BetaTextBlockParam[];
  readonly tools: ChatTool[];
};

/** How the loop ended, as a turn record says it before the turn is stored. */
export type LoopEnd =
  "success" | "refused" | "truncated" | "limit-reached" | "stopped" | "timeout" | "failed";

/**
 * What the loop tells a turn's content record (`lib/chat-record`'s
 * recorder is one): every model request and tool call. Its methods never throw.
 */
export interface LoopRecorder {
  setup(setup: {
    readonly model: string;
    readonly system: readonly { readonly text: string }[] | string;
    readonly tools: readonly { readonly name: string }[];
    readonly thinking?: string;
  }): void;
  modelRequest(response: {
    readonly model: string;
    readonly usage: BetaUsage;
    readonly stopReason: string | null;
    readonly latencyMs: number;
    readonly messageId?: string;
  }): void;
  toolCall(call: {
    readonly toolUseId: string;
    readonly name: string;
    readonly input: unknown;
    readonly isError: boolean;
    readonly latencyMs: number;
  }): void;
  loopEnd(reason: LoopEnd, errorCode?: string | null): void;
}
