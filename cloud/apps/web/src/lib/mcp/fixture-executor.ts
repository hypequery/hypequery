import type { MCPToolExecutor } from "@hypequery/mcp";

/**
 * A tool executor with the shape of the real one and none of its data.
 *
 * No longer what the endpoint serves: a discovery executor over the authorized
 * contract replaced it, and the route no longer imports this.
 * It remains as the transport tests' double: they exercise framing, budgets,
 * deadlines, and cancellation, none of which should depend on a deployment
 * being active or on what a principal may see.
 *
 * It still refuses execution, which is what makes it a safe double. An executor
 * that invented rows would let a transport test pass while the authorization
 * path a real call must cross went unexercised.
 */
export const MCP_GATEWAY_FIXTURE_TOOLS = [
  "get_dataset_schema",
  "list_datasets",
  "query_dataset",
] as const;

const NOT_YET_EXECUTABLE =
  "The hosted MCP gateway cannot execute tools yet. This deployment has no " +
  "authorized catalog bound to it.";

export function createFixtureToolExecutor(): MCPToolExecutor {
  return {
    async listTools() {
      return {
        tools: MCP_GATEWAY_FIXTURE_TOOLS.map((name) => ({
          name,
          description: `${name} (not bound to a deployment yet)`,
          inputSchema: { type: "object" as const, properties: {}, additionalProperties: true },
          annotations: { readOnlyHint: true, idempotentHint: true },
        })),
      };
    },

    async callTool(name: string) {
      return {
        content: [
          {
            type: "text" as const,
            text: MCP_GATEWAY_FIXTURE_TOOLS.includes(name as never)
              ? NOT_YET_EXECUTABLE
              : `Unknown tool: ${name}`,
          },
        ],
        isError: true,
      };
    },

    async listPrompts() {
      return { prompts: [] };
    },

    async getPrompt(name: string) {
      throw new Error(`Unknown prompt: ${name}`);
    },

    getManifestHash() {
      // Not a catalog hash: nothing here is derived from a deployment. A stable
      // sentinel keeps a client from caching this as though it were one.
      return "unbound";
    },
  };
}
