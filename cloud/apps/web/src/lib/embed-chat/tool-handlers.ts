import type { BetaTextBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  RUN_QUERY_TOOL,
  runQueryTool,
  type Answer,
  type QueryObserver,
  type RunQuery,
} from "@/lib/analyses/run-query";
import type { DatasetShape } from "@/lib/analyses/chart-rules";
import type { QueryFeatures } from "@/lib/analyses/query-features";
import {
  ANALYSIS_TOOLS,
  runAnalysisTool,
  type AnalysisEvent,
  type AnalysisToolCallbacks,
} from "@/lib/analyses/tools";
import type { ChatSetup } from "@/lib/chat/types";
import { CHAT_SURFACES } from "@/lib/chat/surfaces";
import {
  offeredTools,
  type ChatSurface,
  type ToolOutcome,
  type ToolSpec,
  type ToolUse,
} from "@/lib/chat/tools";

/** The embedded chat, for a customer's end user. */
export type EmbedChatMode = {
  readonly kind: "embed";
  /** The end user's permission set picks the model tier. */
  readonly model: string;
  /** `embedChatSystemPrompt`: the instructions and the end user's catalog. */
  readonly system: string;
  /** The dataset's field types and formats, for charts and query checks. */
  readonly shapeOf?: (dataset: string) => DatasetShape | undefined;
  /** What the active release's queries may use (`queryFeaturesFor`); the widest when absent. */
  readonly queryFeatures?: QueryFeatures;
  /** The end user's analyses; without them the assistant only answers. */
  readonly analyses?: AnalysisToolCallbacks;
};

/** What the embedded chat's tools show: answer cards and changed analyses. */
export type EmbedToolEvent =
  { readonly type: "answer"; readonly answer: Answer; readonly rowCount?: number } | AnalysisEvent;

/**
 * The chat these tools are called in. The app's registry offers them only to
 * the embedded chat; called in another, they refuse.
 */
type CalledIn = EmbedChatMode | { readonly kind: Exclude<ChatSurface, "embed"> };

type EmbedToolHandler = (
  use: ToolUse,
  mode: CalledIn,
  context: { readonly runQuery?: RunQuery; readonly observeQuery?: QueryObserver },
) => Promise<ToolOutcome<EmbedToolEvent>>;

const UNAVAILABLE = { content: "Not available here.", isError: true, events: [] };

/**
 * run_query for end users: through the gateway as the end user, so their
 * tenant and permission set apply to every query.
 */
export const runEmbedQuery: EmbedToolHandler = async (use, mode, context) => {
  if (mode.kind !== "embed" || !context.runQuery) return UNAVAILABLE;
  const { answer, content, isError, failure } = await runQueryTool(
    use.id,
    use.input,
    context.runQuery,
    mode.shapeOf,
    mode.queryFeatures,
    context.observeQuery,
  );
  return {
    content,
    isError,
    // The end user's chat shows a failed query's step with why.
    ...(failure ? { failure } : {}),
    events: answer
      ? [
          {
            type: "answer",
            answer: {
              answerId: answer.answerId,
              title: answer.title,
              dataset: answer.dataset,
              query: answer.query,
              chart: answer.chart,
              ...(answer.requestId ? { requestId: answer.requestId } : {}),
            },
            rowCount: answer.rowCount,
          },
        ]
      : [],
  };
};

/** The end user's analyses: list, read, create and change them. */
export const runEmbedAnalysisTool: EmbedToolHandler = async (use, mode) => {
  if (mode.kind !== "embed" || !mode.analyses) return UNAVAILABLE;
  const outcome = await runAnalysisTool(use.name, use.input, mode.analyses);
  return {
    content: outcome.content,
    isError: Boolean(outcome.isError),
    events: outcome.event ? [outcome.event] : [],
  };
};

/**
 * The embedded chat's tools, in the order the model sees them: it only
 * queries as the end user and, when the embed allows it, keeps their analyses.
 * The app's registry (`CHAT_TOOLS`) lists them with every other chat's.
 */
export const EMBED_CHAT_TOOLS: readonly ToolSpec<CalledIn, EmbedToolHandler>[] = [
  { tool: RUN_QUERY_TOOL, on: ["embed"], run: runEmbedQuery },
  ...ANALYSIS_TOOLS.map((tool): ToolSpec<CalledIn, EmbedToolHandler> => ({
    tool,
    on: ["embed"],
    when: (mode) => mode.kind === "embed" && mode.analyses !== undefined,
    run: runEmbedAnalysisTool,
  })),
];

/**
 * Runs one tool call. A tool this chat doesn't offer is refused, never run:
 * the end user's chat can't reach the app's tools.
 */
export function runEmbedTool(
  use: ToolUse,
  mode: EmbedChatMode,
  context: { readonly runQuery?: RunQuery; readonly observeQuery?: QueryObserver },
): Promise<ToolOutcome<EmbedToolEvent>> {
  const spec = offeredTools(EMBED_CHAT_TOOLS, mode).find(
    (candidate) => candidate.tool.name === use.name,
  );
  if (!spec)
    return Promise.resolve({
      content: CHAT_SURFACES.embed.wording.unavailableTool(use.name),
      isError: true,
      events: [],
    });
  return spec.run(use, mode, context);
}

/**
 * The embedded chat's model, prompt and tools. Its prompt is built with the
 * end user's catalog, and keeps its own scope rule.
 */
export function embedChatSetup(mode: EmbedChatMode) {
  return {
    model: mode.model,
    system: [
      { type: "text", text: mode.system, cache_control: { type: "ephemeral" } },
    ] satisfies BetaTextBlockParam[],
    tools: offeredTools(EMBED_CHAT_TOOLS, mode).map((spec) => spec.tool),
  } satisfies ChatSetup;
}
