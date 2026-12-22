import type { MCPToolExecutor } from "@hypequery/mcp";
import { z } from "zod";

import { MCP_TOOL_DESCRIPTIONS } from "@/lib/mcp-catalog/agent-guidance";
import { DATA_TOOL_TITLES, operationTitle, toolPresentation } from "@/lib/mcp/tool-annotations";
import type { OperationDefinition } from "@/lib/operations/define";

/**
 * The member connector's tools (decision 0019 §4): every registry
 * operation, plus the per-project data tools with a `project` argument.
 * `feedback.create` is `hypequery_feedback`, under every scope.
 *
 * Scopes let a client ask for less than the member can do: `data:read` for
 * the data tools and project reads, `manage:read` for other reads,
 * `manage:write` for changes. The member's role is still checked on every
 * call, so a scope never grants more than the role allows.
 */
export const CONNECTOR_SCOPES = ["data:read", "manage:read", "manage:write", "build"] as const;
export type ConnectorScope = (typeof CONNECTOR_SCOPES)[number];

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

export type ConnectorTool =
  | { readonly kind: "operation"; readonly tool: Tool; readonly operation: OperationDefinition }
  | { readonly kind: "data"; readonly tool: Tool; readonly dataTool: MemberDataToolName }
  /** The dashboard assistant's draft tools, on chat-owned projects. */
  | { readonly kind: "draft"; readonly tool: Tool };

export const DATA_TOOLS = ["list_datasets", "get_dataset_schema", "query_dataset"] as const;
export type DataToolName = (typeof DATA_TOOLS)[number];

/**
 * Core's `get_business_context` (`GET_BUSINESS_CONTEXT_TOOL`), named here so
 * this module stays safe to import in the browser. A member's tool only:
 * business context is the organisation's own notes (decision 0024 §1), so
 * the customer connector, which lists `DATA_TOOLS`, never offers it.
 */
export const BUSINESS_CONTEXT_TOOL = "get_business_context";
export type MemberDataToolName = DataToolName | typeof BUSINESS_CONTEXT_TOOL;

/**
 * Core's description of the tool (`coreBusinessContextTool`, which a test
 * holds this to). The connector lists one set of tools for every project, so
 * it is always listed; a project without business context says so when called.
 */
export const BUSINESS_CONTEXT_DESCRIPTION =
  "Get the business context for these datasets: what the business does, KPI definitions, " +
  "the glossary of business terms, reporting conventions (currency, time zone, fiscal year) " +
  "and known data caveats. Read it before interpreting or presenting numbers.";

/**
 * The tools a data question needs, in the order it calls them. A client that
 * defers tool definitions until it searches for them (Claude Code's tool
 * search) loads these with the session instead, so the commonest job costs no
 * search. Everything else stays deferred: over a hundred definitions up front
 * would spend the context the deferral exists to save.
 *
 * A tool loaded up front keeps only the first 4,096 characters of its
 * description in Claude Code, so these descriptions stay under that.
 */
export const CORE_TOOLS = [
  "projects_list",
  "list_datasets",
  "get_dataset_schema",
  "query_dataset",
] as const;

/** Claude Code's per-tool request to load with the session; other clients ignore it. */
export const ALWAYS_LOAD_META = { "anthropic/alwaysLoad": true } as const;

function withCoreLoading(entry: ConnectorTool): ConnectorTool {
  if (!(CORE_TOOLS as readonly string[]).includes(entry.tool.name)) return entry;
  return { ...entry, tool: { ...entry.tool, _meta: { ...entry.tool._meta, ...ALWAYS_LOAD_META } } };
}

/** `projects.connectInfo` → `projects_connect_info`. */
export function toolName(operationName: string): string {
  return operationName
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/\./g, "_")
    .toLowerCase();
}

const PROJECT_PROPERTY = {
  type: "string",
  description: "The project's slug, from projects_list.",
} as const;

function operationScopes(operation: OperationDefinition): readonly ConnectorScope[] {
  if (operation.surfaces?.connectorScope === "any") return CONNECTOR_SCOPES;
  if (operation.surfaces?.connectorScope === "build") return ["build"];
  if (operation.http.method !== "GET") return ["manage:write"];
  return operation.name.startsWith("projects.") ? ["data:read", "manage:read"] : ["manage:read"];
}

/** Which scopes let a client see and call a tool; any one of them is enough. */
export function toolScopes(tool: ConnectorTool): readonly ConnectorScope[] {
  if (tool.kind === "data") return ["data:read"];
  if (tool.kind === "draft") return ["build"];
  return operationScopes(tool.operation);
}

function operationTool(operation: OperationDefinition): ConnectorTool {
  const schema = z.toJSONSchema(operation.input, { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  const properties = { ...((schema.properties as Record<string, unknown>) ?? {}) };
  if (operation.scope === "project") properties.project = PROJECT_PROPERTY;
  if (operation.destructive) {
    properties.confirm = {
      type: "boolean",
      description: "Set to true only after the user has agreed to this change.",
    };
  }
  // From the registry: a GET reads, and only a read is claimed to be safe to
  // repeat. Anything else is marked destructive (see toolPresentation).
  const readOnly = operation.http.method === "GET";
  return {
    kind: "operation",
    operation,
    tool: {
      name: operation.surfaces?.connectorName ?? toolName(operation.name),
      description: operation.summary,
      inputSchema: { ...schema, type: "object", properties } as Tool["inputSchema"],
      ...toolPresentation(operation.surfaces?.connectorTitle ?? operationTitle(operation.name), {
        readOnly,
        idempotent: readOnly,
        openWorld: operation.surfaces?.openWorld === true,
      }),
    },
  };
}

export const PROJECT_NOTE = " Pass project: a slug from projects_list.";

function dataTool(
  name: MemberDataToolName,
  properties: Record<string, unknown>,
  required: string[],
): ConnectorTool {
  const description =
    name === BUSINESS_CONTEXT_TOOL ? BUSINESS_CONTEXT_DESCRIPTION : MCP_TOOL_DESCRIPTIONS[name];
  return {
    kind: "data",
    dataTool: name,
    tool: {
      name,
      description: `${description}${PROJECT_NOTE}`,
      // Generic across projects: the project's own validators check the call
      // and answer with a correctable error naming what to fix.
      inputSchema: {
        type: "object",
        properties: { project: PROJECT_PROPERTY, ...properties },
        required: ["project", ...required],
        additionalProperties: true,
      } as Tool["inputSchema"],
      ...toolPresentation(DATA_TOOL_TITLES[name], {
        readOnly: true,
        idempotent: true,
      }),
    },
  };
}

const DATA_TOOL_DEFINITIONS: readonly ConnectorTool[] = [
  dataTool("list_datasets", {}, []),
  dataTool("get_dataset_schema", { dataset: { type: "string" } }, ["dataset"]),
  dataTool(
    "query_dataset",
    {
      dataset: { type: "string" },
      measures: { type: "array", items: { type: "string" } },
      dimensions: { type: "array", items: { type: "string" } },
      filters: { type: "array", items: { type: "object" } },
      grain: { type: "string" },
      orderBy: { type: "array", items: { type: "object" } },
      limit: { type: "integer", minimum: 1 },
      offset: { type: "integer", minimum: 0 },
    },
    ["dataset"],
  ),
  // Listed last, as Core lists it. `list_datasets` points here when it carries
  // only the summary of a long business context.
  dataTool(BUSINESS_CONTEXT_TOOL, {}, []),
];

export function connectorTools(
  operations: readonly OperationDefinition[],
  draftTools: readonly Tool[] = [],
): readonly ConnectorTool[] {
  const tools: ConnectorTool[] = [
    ...operations.filter((operation) => operation.surfaces?.connector !== false).map(operationTool),
    ...DATA_TOOL_DEFINITIONS,
    ...draftTools.map((tool): ConnectorTool => ({ kind: "draft", tool })),
  ];
  return tools.map(withCoreLoading);
}
