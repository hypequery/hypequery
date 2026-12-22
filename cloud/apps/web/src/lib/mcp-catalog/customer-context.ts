import type { MCPToolExecutor } from "@hypequery/mcp";

/**
 * Customer context on the tenant `/mcp` (decision 0024 §3–§4).
 *
 * A caller signed in for one customer gets the provider's notes in
 * `list_datasets` as `customerContext`: one text with the layers labelled,
 * widest first (all customers, then this customer), composed as embedded
 * chat's prompt block is (`composeCustomerContext`), so an agent built on the
 * SDK reads what embedded chat reads.
 *
 * Applied per request, after the discovery cache: the cached catalog never
 * holds a note, so no cache entry can carry one tenant's note to another.
 */

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];
type Json = Record<string, unknown>;

export const CUSTOMER_CONTEXT_FIELD = "customerContext";

const CUSTOMER_CONTEXT_SCHEMA = { type: "string" } as const;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Adds `customerContext` to the success branch of Core's `list_datasets`
 * output schema, which allows no other properties, so a client that validates
 * structured results accepts the field.
 */
function withCustomerContextSchema(tool: Tool): Tool {
  const schema = tool.outputSchema as Json | undefined;
  const branches = schema?.oneOf;
  if (!Array.isArray(branches)) return tool;
  const oneOf = branches.map((branch) => {
    const properties = isObject(branch) ? branch.properties : undefined;
    if (!isObject(properties) || !("datasets" in properties)) return branch;
    return {
      ...branch,
      properties: { ...properties, [CUSTOMER_CONTEXT_FIELD]: CUSTOMER_CONTEXT_SCHEMA },
    };
  });
  return { ...tool, outputSchema: { ...schema, oneOf } as unknown as Tool["outputSchema"] };
}

/**
 * Wraps a discovery executor so `list_datasets` carries the caller's customer
 * context.
 *
 * `loadContext` must read only the project's all-customers note and the note
 * of the tenant the verified token names; it returns undefined when neither
 * exists, and then the result is exactly the inner one. It runs at most once
 * per executor (once per request), and only when `list_datasets` succeeds. If
 * it fails, the list is served without the context rather than refused, as
 * schema notes are: the catalog is still correct. Nothing from the note or the
 * failure reaches the log line or the caller.
 */
export function withCustomerContext(
  executor: MCPToolExecutor,
  loadContext: () => Promise<string | undefined>,
): MCPToolExecutor {
  let context: Promise<string | undefined> | undefined;
  const load = () =>
    (context ??= loadContext().catch((error: unknown) => {
      console.error("MCP customer context unavailable.", {
        code: "HQ_CLOUD_MCP_CUSTOMER_CONTEXT_UNAVAILABLE",
        ...(error instanceof Error ? { name: error.name } : {}),
      });
      return undefined;
    }));
  return {
    ...executor,
    listTools: async (signal) => {
      const manifest = await executor.listTools(signal);
      return {
        ...manifest,
        tools: manifest.tools.map((tool) =>
          tool.name === "list_datasets" ? withCustomerContextSchema(tool) : tool,
        ),
      };
    },
    listPrompts: (signal) => executor.listPrompts(signal),
    getPrompt: (name, args, signal) => executor.getPrompt(name, args, signal),
    // The output schema differs from the inner manifest's, so the hash must
    // too. The notes themselves are data, like rows, and don't enter it.
    getManifestHash: () => `${executor.getManifestHash()}:customer-context:v1`,
    async callTool(name, args, signal) {
      const result = await executor.callTool(name, args, signal);
      if (name !== "list_datasets" || result.isError || !isObject(result.structuredContent)) {
        return result;
      }
      const text = await load();
      if (text === undefined) return result;
      const value = { ...result.structuredContent, [CUSTOMER_CONTEXT_FIELD]: text };
      return {
        ...result,
        content: [{ type: "text", text: JSON.stringify(value) }],
        structuredContent: value,
      };
    },
  };
}
