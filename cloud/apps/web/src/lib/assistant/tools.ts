import type Anthropic from "@anthropic-ai/sdk";
import { PUBLISHED_RUN_QUERY_TOOL, RUN_QUERY_TOOL } from "@/lib/analyses/run-query";
import { EVENT_ANALYSIS_TOOL } from "@/lib/analyses/run-event-analysis";
import { offersEventAnalysis, runEventAnalysis } from "./event-analysis-tool";
import { RESOLVE_QUESTION_TOOL, runResolveQuestion } from "./resolve-tool";
import { DIAGNOSE_TOOL, diagnosing, runDiagnose } from "./diagnose-tool";
import { ASK_USER_TOOL } from "@/lib/chat/questions";
import {
  getModel,
  proposeDraft,
  requestMetric,
  queriedContract,
  runDashboardTool,
  runOpenDashboard,
  runAskUser,
  runCheckJoin,
  runConfirmMeasures,
  runDraftTool,
  runQuery,
  type Stage,
  type ToolContext,
  type ToolHandler,
  type ToolOutcome,
  type ToolUse,
} from "./tool-run";
import type { ChatMode } from "./chat-types";
import { SEMANTIC_DRAFT_TOOLS } from "@/lib/semantic-draft/tools/tool-schemas";
import { CHECK_JOIN_TOOL } from "@/lib/semantic-draft/tools/check-join-tool";
import { CONFIRM_MEASURES_TOOL } from "@/lib/semantic-draft/tools/confirm-measures-tool";
import { CHAT_SURFACES } from "@/lib/chat/surfaces";
import { ANALYSIS_TOOLS, OPEN_ANALYSIS_TOOL } from "@/lib/analyses/tools";
import { EMBED_CHAT_TOOLS } from "@/lib/embed-chat/tool-handlers";
import { offeredTools, type ChatSurface, type ToolSpec as ChatToolSpec } from "@/lib/chat/tools";

export type { ChatSurface };

/** One tool: what the model sees, which chats offer it, when, and how it runs. */
export type ToolSpec = ChatToolSpec<ChatMode, ToolHandler>;

const GET_MODEL_TOOL: Anthropic.Tool = {
  name: "get_model",
  description:
    "Return the published data model (datasets, dimensions, measures, filters, relationships, access) and the business profile.",
  strict: true,
  input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
};

const PROPOSE_DRAFT_TOOL: Anthropic.Tool = {
  name: "propose_draft",
  description:
    "Offer to make a change to the data model in a draft. Production stays locked; the user chooses to start a draft or add it to one of theirs.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      request: {
        type: "string",
        description:
          "The change as a self-contained instruction for the draft's assistant, e.g. 'Add a measure net_revenue to orders: revenue minus refunds.'",
      },
    },
    required: ["request"],
    additionalProperties: false,
  },
};

const REQUEST_METRIC_TOOL: Anthropic.Tool = {
  name: "request_metric",
  description:
    "Ask the team who maintains the data model for a metric or breakdown Production doesn't have yet. They see the request and can add it.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      request: {
        type: "string",
        description:
          "What the user wants, in their words and self-contained, e.g. 'Net revenue (revenue minus refunds) by month, split by plan.'",
      },
    },
    required: ["request"],
    additionalProperties: false,
  },
};

/** Whether this Production chat asks the team for model changes rather than offering a draft. */
const requestsChanges = (mode: ChatMode) =>
  mode.kind === "published" && mode.modelChanges === "request";

const CLOUD: readonly ChatSurface[] = ["draft", "published"];

/**
 * Every chat's tools in one place. A draft edits its working copy; Production
 * reads the published model and hands changes to a draft; both query, ask and
 * remember. The embedded chat only queries as the end user and, when the
 * embed allows it, keeps their analyses (`EMBED_CHAT_TOOLS`, which it runs
 * itself). Order is the order each chat's model sees them in.
 */
export const CHAT_TOOLS: readonly ToolSpec[] = [
  ...SEMANTIC_DRAFT_TOOLS.map((tool): ToolSpec => ({ tool, on: ["draft"], run: runDraftTool })),
  // Evidence before any join is added or refused.
  { tool: CHECK_JOIN_TOOL, on: ["draft"], run: runCheckJoin },
  // The member's confirmation, when they ask for it in the chat.
  { tool: CONFIRM_MEASURES_TOOL, on: ["draft"], run: runConfirmMeasures },
  { tool: GET_MODEL_TOOL, on: ["published"], run: getModel },
  // Members who edit the model get a draft offer; Analysts ask the team instead.
  {
    tool: PROPOSE_DRAFT_TOOL,
    on: ["published"],
    when: (mode) => !requestsChanges(mode),
    run: proposeDraft,
  },
  { tool: REQUEST_METRIC_TOOL, on: ["published"], when: requestsChanges, run: requestMetric },
  // Production reads the question against the glossary and fields first.
  {
    tool: RESOLVE_QUESTION_TOOL,
    on: ["published"],
    when: (mode) => queriedContract(mode) !== null,
    run: runResolveQuestion,
  },
  // A message that flags an earlier answer's step is diagnosed first.
  { tool: DIAGNOSE_TOOL, on: ["published"], when: diagnosing, run: runDiagnose },
  // Production's run_query also says how it read the question (interpretation).
  {
    tool: PUBLISHED_RUN_QUERY_TOOL,
    on: ["published"],
    when: (mode) => queriedContract(mode) !== null,
    run: runQuery,
  },
  {
    tool: RUN_QUERY_TOOL,
    on: ["draft"],
    // A draft's saved staging release; a draft with nothing staged can't query.
    when: (mode) => queriedContract(mode) !== null,
    run: runQuery,
  },
  // AN-V3: funnels and retention, where the queried release has an event dataset.
  { tool: EVENT_ANALYSIS_TOOL, on: CLOUD, when: offersEventAnalysis, run: runEventAnalysis },
  // Production's dashboards: built and changed as the member, never from a draft.
  ...ANALYSIS_TOOLS.map((tool): ToolSpec => ({ tool, on: ["published"], run: runDashboardTool })),
  // Opens one beside the chat, in the pane only Production's chat has.
  { tool: OPEN_ANALYSIS_TOOL, on: ["published"], run: runOpenDashboard },
  { tool: ASK_USER_TOOL, on: CLOUD, run: runAskUser },
  ...EMBED_CHAT_TOOLS,
];

/** The tools this chat offers, in order. */
export function toolsFor(mode: ChatMode): ToolSpec[] {
  return offeredTools(CHAT_TOOLS, mode);
}

/**
 * Runs one tool call. A tool this chat doesn't offer is refused, never run:
 * the model can't edit a draft from Production, or query without a release.
 */
export function runTool(
  use: ToolUse,
  mode: ChatMode,
  context: ToolContext,
  stage: Stage,
): Promise<ToolOutcome> {
  const spec = toolsFor(mode).find((candidate) => candidate.tool.name === use.name);
  if (!spec)
    return Promise.resolve({
      content: CHAT_SURFACES[mode.kind].wording.unavailableTool(use.name),
      isError: true,
      events: [],
    });
  return spec.run(use, mode, context, stage);
}
