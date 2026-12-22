import type { MCPToolExecutor } from "@hypequery/mcp";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

import type { McpPrincipalContext } from "@/lib/mcp/authorization";
import { DATA_TOOLS, type DataToolName } from "./tools";

/**
 * What a customer's grant reaches on the app's `/mcp` (decision 0019
 * §13): the data tools, with no `project` argument, for the one project and
 * tenant its grant binds, plus feedback. Never a registry operation, a draft
 * tool or a prompt: those are for members. The data tools are exactly the
 * customer origin's, so the permission set, constraints, limits, metering and
 * request logs apply as they do there.
 */

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];
type CallResult = Awaited<ReturnType<MCPToolExecutor["callTool"]>>;

/** A tool a customer grant is offered beyond the data tools. */
export type CustomerTool = {
  readonly tool: Tool;
  readonly run: (input: {
    readonly args: Record<string, unknown>;
    readonly principal: McpPrincipalContext;
    readonly target: ProtocolDeploymentReleaseTarget;
    readonly signal?: AbortSignal;
  }) => Promise<CallResult>;
};

/**
 * Tools a customer grant gets beyond the data tools. `hypequery_feedback`
 * is added around this executor by the connector route, with the
 * other MCP endpoints' wrapper, so this list stays empty.
 */
export const CUSTOMER_EXTRA_TOOLS: readonly CustomerTool[] = [];

const DATA_TOOL_NAMES: ReadonlySet<string> = new Set(DATA_TOOLS);

export interface CustomerExecutorInput {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly principal: McpPrincipalContext;
  /** The project's data tools for this principal (`createTargetDataExecutor`). */
  readonly data: MCPToolExecutor;
  readonly signal?: AbortSignal;
  /** Injected in tests; defaults to `CUSTOMER_EXTRA_TOOLS`. */
  readonly extraTools?: readonly CustomerTool[];
}

function unknownTool(name: string): CallResult {
  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

export function createCustomerConnectorExecutor(input: CustomerExecutorInput): MCPToolExecutor {
  const extras = input.extraTools ?? CUSTOMER_EXTRA_TOOLS;
  return {
    async listTools(signal) {
      const { tools } = await input.data.listTools(signal);
      return {
        tools: [
          ...tools.filter((tool) => DATA_TOOL_NAMES.has(tool.name)),
          ...extras.map((extra) => extra.tool),
        ],
      };
    },
    async callTool(name, args, signal) {
      if (DATA_TOOL_NAMES.has(name)) {
        // The project is the grant's. A `project` a model carried over from
        // the member connector is dropped, never used to choose one.
        const { project: _ignored, ...rest } = args ?? {};
        void _ignored;
        return input.data.callTool(name as DataToolName, rest, signal);
      }
      const extra = extras.find((candidate) => candidate.tool.name === name);
      if (!extra) return unknownTool(name);
      return extra.run({
        args: args ?? {},
        principal: input.principal,
        target: input.target,
        ...(signal ? { signal } : {}),
      });
    },
    async listPrompts() {
      return { prompts: [] };
    },
    async getPrompt(name) {
      throw new Error(`Unknown prompt: ${name}`);
    },
    getManifestHash() {
      return `customer:${input.data.getManifestHash()}`;
    },
  };
}
