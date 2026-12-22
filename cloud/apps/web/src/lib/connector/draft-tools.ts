import type { MCPToolExecutor } from "@hypequery/mcp";

import { toolNameTitle, toolPresentation } from "@/lib/mcp/tool-annotations";
import { CHAT_TOOLS, runTool } from "@/lib/assistant/tools";
import type { Stage, ToolOutcome } from "@/lib/assistant/tool-run";

/**
 * The dashboard assistant's draft tools, offered to the member's own Claude on
 * the connector (decision 0019 §10). Same tools, same evidence checks
 * and gates: only the reasoning moves to the client.
 *
 * Left out: `ask_user` (Claude asks in its own chat), `run_query` (it
 * queries a draft's staging release as the browser session; Claude checks
 * numbers with the data tools on Production instead). `confirm_measures` records the member's own
 * confirmation only on their message in the in-app chat, which a client
 * doesn't pass; members confirm in the app's review.
 */
type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

const NOT_ON_CONNECTOR = new Set([
  "ask_user",
  "run_query",
  // AN-V3: like run_query, it runs on the draft's staging release as the browser session.
  "run_event_analysis",
  // Opens a dashboard in the Production chat's pane, which an outside client doesn't have.
  "open_analysis",
  "confirm_measures",
]);
/**
 * Tools that read the draft or the data and change nothing. A client may call
 * them without asking the member, so they are also run without creating a
 * draft (`isReadOnlyDraftTool`).
 */
const READ_ONLY = new Set([
  "get_draft",
  "diff_production",
  "suggest_fields",
  "check_gates",
  "check_join",
]);

/** True for a draft tool annotated `readOnlyHint`: its run must write nothing. */
export function isReadOnlyDraftTool(name: string): boolean {
  return READ_ONLY.has(name);
}

export type DraftToolName = string;

export function draftToolSpecs() {
  return CHAT_TOOLS.filter(
    (spec) => spec.on.includes("draft") && !NOT_ON_CONNECTOR.has(spec.tool.name),
  );
}

const PROJECT_AND_DRAFT = {
  project: { type: "string", description: "The project's slug, from projects_list." },
  draft: {
    type: "string",
    description: "A draft id from drafts_open or drafts_list; omit for your own working draft.",
  },
} as const;

export function draftMcpTool(spec: (typeof CHAT_TOOLS)[number]): Tool {
  const schema = spec.tool.input_schema as {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  const readOnly = isReadOnlyDraftTool(spec.tool.name);
  return {
    name: spec.tool.name,
    description: `${spec.tool.description ?? ""} Edits apply to the draft directly; nothing is live until it is published.`,
    inputSchema: {
      type: "object",
      properties: { ...PROJECT_AND_DRAFT, ...(schema.properties ?? {}) },
      required: ["project", ...(schema.required ?? [])],
    } as Tool["inputSchema"],
    // An edit changes the draft, so Claude asks before it (see toolPresentation).
    ...toolPresentation(toolNameTitle(spec.tool.name), { readOnly, idempotent: readOnly }),
  };
}

/**
 * Runs one draft tool. A relationship is measured before it is added: the
 * connector has no turn to carry `check_join`'s evidence between calls, so
 * `upsert_relationship` checks the join itself first, in the same stage.
 */
export async function runDraftTool(
  name: string,
  input: Record<string, unknown>,
  session: Parameters<typeof runTool>[1],
  context: Parameters<typeof runTool>[2],
  requestId: string,
): Promise<ToolOutcome> {
  const stage: Stage = { contract: null };
  if (name === "upsert_relationship") {
    const check = await runTool(
      {
        id: `${requestId}-check`,
        name: "check_join",
        input: { dataset: input.dataset, from: input.from, target: input.target, to: input.to },
      },
      session,
      context,
      stage,
    );
    const upsert = await runTool({ id: requestId, name, input }, session, context, stage);
    return {
      content: `check_join: ${check.content}\n\nupsert_relationship: ${upsert.content}`,
      isError: upsert.isError,
      events: [],
    };
  }
  return runTool({ id: requestId, name, input }, session, context, stage);
}
