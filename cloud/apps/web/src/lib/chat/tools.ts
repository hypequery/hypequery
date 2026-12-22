import type Anthropic from "@anthropic-ai/sdk";
import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { QueryFailure } from "@hypequery/embed/internal/protocol";

/**
 * A chat the assistant runs in: a draft it edits, Production, which it only
 * reads, or the embedded chat customers' end users ask about their own data.
 */
export type ChatSurface = "draft" | "published" | "embed";

/** A tool as the model sees it. */
export type ChatTool = Anthropic.Tool | BetaTool;

export type ToolUse = { readonly id: string; readonly name: string; readonly input: unknown };

/**
 * What one tool call returns: the result the model reads, and the events the
 * chat shows. A failed query says why (`failure`), for its step.
 */
export type ToolOutcome<Event> = {
  content: string;
  isError: boolean;
  events: Event[];
  failure?: QueryFailure;
};

/**
 * One tool: what the model sees, which chats offer it, when, and how it runs.
 * Each surface's handlers take their own arguments (`Run`).
 */
export type ToolSpec<Mode, Run> = {
  readonly tool: ChatTool;
  readonly on: readonly ChatSurface[];
  /** Offered only when this holds, e.g. run_query once there is a release to query. */
  readonly when?: (mode: Mode) => boolean;
  readonly run: Run;
};

/** The tools of `specs` this chat offers, in order. */
export function offeredTools<
  Mode extends { readonly kind: ChatSurface },
  Spec extends ToolSpec<Mode, unknown>,
>(specs: readonly Spec[], mode: Mode): Spec[] {
  return specs.filter((spec) => spec.on.includes(mode.kind) && (spec.when?.(mode) ?? true));
}

/**
 * A tool's error the chat shows the member as it is (a read-only or missing
 * draft), rather than a generic failure.
 */
export class ChatToolError extends Error {}
