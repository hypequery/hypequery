import type { MCPToolExecutor } from "@hypequery/mcp";

/**
 * Tool titles and behaviour hints. Claude's connector directory
 * requires a title and `readOnlyHint` or `destructiveHint` on every tool, and
 * ChatGPT's requires `readOnlyHint`, `destructiveHint` and `openWorldHint` as
 * explicit booleans. Every tool on every hypequery MCP surface carries all
 * five, through this helper or (for the data tools) Core's identical shape.
 */

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

export type ToolBehaviour = {
  /** Changes nothing anywhere. */
  readonly readOnly: boolean;
  /** A repeat call with the same arguments has no further effect. */
  readonly idempotent: boolean;
  /**
   * Reaches beyond hypequery and the project's own ClickHouse. Only
   * `members_invite`, which emails an address the caller gives (and is off the
   * member connector).
   */
  readonly openWorld?: boolean;
};

/**
 * `title` and `annotations` for a tool, with the title in both places MCP
 * defines one.
 *
 * Every tool that isn't read-only is marked destructive. Claude's directory
 * asks for `destructiveHint: true` on "tools that modify or delete data", and
 * Claude asks the user before each call to one, so a change never runs
 * unseen. This is MCP's own default for a tool that isn't read-only. The
 * registry's `destructive` flag is narrower: it is what needs `confirm: true`.
 */
export function toolPresentation(
  title: string,
  behaviour: ToolBehaviour,
): Required<Pick<Tool, "title" | "annotations">> {
  return {
    title,
    annotations: {
      title,
      readOnlyHint: behaviour.readOnly,
      destructiveHint: !behaviour.readOnly,
      idempotentHint: behaviour.idempotent,
      openWorldHint: behaviour.openWorld ?? false,
    },
  };
}

/** The data tools' titles: Core's, so the same tool reads the same on every surface. */
export const DATA_TOOL_TITLES = {
  list_datasets: "List datasets",
  get_dataset_schema: "Inspect dataset schema",
  query_dataset: "Query dataset",
  get_business_context: "Get business context",
} as const;

/** `permissionSets` → `permission sets`; `upsert_measure` → `upsert measure`. */
function words(identifier: string): string {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `projects.connectInfo` → `Projects: connect info`. */
export function operationTitle(operationName: string): string {
  const [resource, ...action] = operationName.split(".");
  return action.length === 0
    ? capitalised(words(operationName))
    : `${capitalised(words(resource!))}: ${words(action.join(" "))}`;
}

/** `upsert_measure` → `Upsert measure`. */
export function toolNameTitle(toolName: string): string {
  return capitalised(words(toolName));
}
