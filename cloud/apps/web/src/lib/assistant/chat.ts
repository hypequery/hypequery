import type Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { creditMeter } from "@/lib/billing/credit-meter";
import { type RunQuery } from "@/lib/analyses/run-query";
import { SEMANTIC_DRAFT_MODEL, type ChatMode, type RunnerEvent } from "./chat-types";
import { compactMessages } from "@/lib/chat/usage";
import { runChatLoop } from "@/lib/chat/loop";
import { chatSetup } from "./prompts";
import { runTool } from "./tools";
import type { Stage, ToolContext } from "./tool-run";
import { CHAT_SURFACES } from "@/lib/chat/surfaces";
import type { dashboardToolCallbacks } from "@/lib/dashboards/assistant";
import type { JoinQuery } from "@hypequery/onboard-engine/join-candidate-runner";
import { tracedRunQuery, type AssistantTurnTrace } from "@/lib/request-logs/assistant-trace";
import type { TurnRecorder } from "@/lib/chat-record/recorder";

export * from "./chat-types";
export { chatSetup, semanticDraftSystemPrompt } from "./prompts";
export { toolActivity, toolStep } from "@/lib/chat/activity";
export { runChatLoop } from "@/lib/chat/loop";
export { CompactionError, contextTokensOf, weightedTokens } from "@/lib/chat/usage";

/** One turn of an app chat, a draft or Production, for a member. */
export function runSemanticDraftChat(input: {
  readonly client: Pick<Anthropic, "beta">;
  readonly messages: BetaMessageParam[];
  readonly mode: ChatMode;
  readonly projectId: string;
  readonly organizationId: string;
  readonly userId: string;
  /** The chat the turn runs in. */
  readonly threadId?: string;
  /** Production: runs `run_query` as the member. */
  readonly runQuery?: RunQuery;
  /** Drafts: what is live, for `diff_production`. */
  readonly readProduction?: () => Promise<ProtocolDeploymentContractAnyVersion | null>;
  /** Production: the project's dashboards, as the member. */
  readonly dashboards?: ReturnType<typeof dashboardToolCallbacks>;
  /** Drafts: bounded join probes for `check_join`. */
  readonly joinQuery?: () => Promise<JoinQuery>;
  /** The member's own message this turn, for tools that act on their say-so. */
  readonly memberMessage?: string;
  /** The deployment's assistant model (`ANTHROPIC_ASSISTANT_MODEL`); the default when omitted. */
  readonly model?: string;
  /** The turn's request-log entry: metadata only. */
  readonly trace?: AssistantTurnTrace;
  /** The turn record: content, scoped like the thread. */
  readonly recorder?: TurnRecorder;
  readonly signal?: AbortSignal;
}): AsyncGenerator<RunnerEvent> {
  const context: ToolContext = {
    projectId: input.projectId,
    userId: input.userId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.runQuery ? { runQuery: tracedRunQuery(input.runQuery, input.trace) } : {}),
    ...(input.recorder
      ? { observeQuery: input.recorder.observeQuery, recordEvent: input.recorder.event }
      : {}),
    ...(input.readProduction ? { readProduction: input.readProduction } : {}),
    ...(input.dashboards ? { dashboards: input.dashboards } : {}),
    ...(input.joinQuery ? { joinQuery: input.joinQuery } : {}),
    ...(input.memberMessage ? { memberMessage: input.memberMessage } : {}),
  };
  // The proposal built in `ask` mode, carried across this turn's tool calls.
  const stage: Stage = { contract: null };
  return runChatLoop({
    client: input.client,
    messages: input.messages,
    setup: () => {
      const setup = chatSetup(input.mode);
      // The app's chats run on the deployment's model; the embedded chat keeps its tier's.
      return input.model && input.mode.kind !== "embed" ? { ...setup, model: input.model } : setup;
    },
    surface: CHAT_SURFACES[input.mode.kind],
    runTool: (use) => runTool(use, input.mode, context, stage),
    // The app's chat and embedded chat draw on one AI credit pool (0014 §7).
    ...(input.mode.kind === "embed"
      ? {}
      : {
          meter: creditMeter({
            organizationId: input.organizationId,
            projectId: input.projectId,
            surface: input.mode.kind,
            operation: "reply",
          }),
        }),
    ...(input.trace ? { trace: input.trace } : {}),
    ...(input.recorder ? { recorder: input.recorder } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

/**
 * Summarizes an app chat's transcript into one block, with the chat's own
 * system prompt and tools. The summary spends AI credit like a reply.
 */
export async function compactTranscript(input: {
  readonly client: Pick<Anthropic, "beta">;
  readonly mode: ChatMode;
  readonly messages: BetaMessageParam[];
  readonly organizationId: string;
  readonly projectId?: string;
  /** The deployment's assistant model; the default when omitted. */
  readonly model?: string;
  readonly signal?: AbortSignal;
}): Promise<{ messages: BetaMessageParam[]; contextTokens: number }> {
  const { system, tools } = chatSetup(input.mode);
  return compactMessages({
    client: input.client,
    model: input.model ?? SEMANTIC_DRAFT_MODEL,
    system,
    tools,
    messages: input.messages,
    ...(input.mode.kind === "embed"
      ? {}
      : {
          meter: creditMeter({
            organizationId: input.organizationId,
            ...(input.projectId ? { projectId: input.projectId } : {}),
            surface: input.mode.kind,
            operation: "compaction",
          }),
        }),
    ...(input.signal ? { signal: input.signal } : {}),
  });
}
