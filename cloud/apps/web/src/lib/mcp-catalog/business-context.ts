import {
  createMCPErrorResponse,
  createMCPExecutor,
  getBusinessContextTool,
  listDatasetsTool,
  type DatasetRegistry,
  type MCPBusinessContext,
  type MCPToolExecutor,
} from "@hypequery/mcp";
import type { DatasetClient } from "@hypequery/datasets";
import {
  hashProtocolBusinessContext,
  isEmptyProtocolBusinessContext,
  validateProtocolBusinessContext,
  type ProtocolBusinessContext,
} from "@hypequery/protocol";

/**
 * Business context on the hosted MCP, as Core serves it locally.
 *
 * A code project publishes reviewed business context with its release (a
 * version 2 bundle). Core's local executor carries it in `list_datasets` and
 * answers `get_business_context` with it, and the agent SDKs
 * (`@hypequery/agent`, Python `hypequery.agent`) expect the tenant endpoint to
 * do the same. The gateway builds on Core's discovery executor and adds the
 * context here, with Core's own tool functions and tool definition rather than
 * a copy of them.
 */

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

export const GET_BUSINESS_CONTEXT_TOOL = "get_business_context";

/** The document as an agent reads it; an empty document is the same as none. */
export function agentBusinessContext(
  document: ProtocolBusinessContext | undefined,
): MCPBusinessContext | undefined {
  if (document === undefined) return undefined;
  const validated = validateProtocolBusinessContext(document);
  if (isEmptyProtocolBusinessContext(validated)) return undefined;
  const { kind: _kind, version: _version, ...context } = validated;
  void _kind;
  void _version;
  return context;
}

let coreTool: Promise<Tool> | undefined;

/**
 * Core's `get_business_context` definition (name, description, schemas,
 * annotations), read from Core's local executor so the hosted tool can't drift
 * from it. That executor needs a query client to construct; it is never called,
 * because only `listTools` is.
 */
export function coreBusinessContextTool(): Promise<Tool> {
  coreTool ??= createMCPExecutor({
    datasets: {},
    analytics: {} as DatasetClient,
    businessContext: { kind: "hypequery-business-context", version: 1, summary: "-" },
  })
    .listTools()
    .then(({ tools }) => {
      const tool = tools.find((candidate) => candidate.name === GET_BUSINESS_CONTEXT_TOOL);
      if (!tool) throw new Error("Core no longer lists get_business_context.");
      return tool;
    });
  return coreTool;
}

/** Changes the manifest hash with the context, so a client relists when it changes. */
export function businessContextHash(document: ProtocolBusinessContext): string {
  return hashProtocolBusinessContext(document);
}

/**
 * Adds the release's business context to a discovery executor: `list_datasets`
 * carries it (in full up to Core's inline limit, else the summary and a
 * pointer), and `get_business_context` is listed last and returns all of it.
 */
export function withBusinessContext(
  executor: MCPToolExecutor,
  datasets: DatasetRegistry,
  document: ProtocolBusinessContext,
): MCPToolExecutor {
  const context = agentBusinessContext(document);
  if (context === undefined) return executor;
  const hash = businessContextHash(document);
  return {
    ...executor,
    async listTools(signal) {
      const [manifest, tool] = await Promise.all([
        executor.listTools(signal),
        coreBusinessContextTool(),
      ]);
      return { ...manifest, tools: [...manifest.tools, tool] };
    },
    async callTool(name, args, signal) {
      try {
        if (name === "list_datasets") return await listDatasetsTool(datasets, context);
        if (name === GET_BUSINESS_CONTEXT_TOOL) return await getBusinessContextTool(context);
      } catch (error) {
        return createMCPErrorResponse(error);
      }
      return executor.callTool(name, args, signal);
    },
    listPrompts: (signal) => executor.listPrompts(signal),
    getPrompt: (name, args, signal) => executor.getPrompt(name, args, signal),
    getManifestHash() {
      return `${executor.getManifestHash()}:business-context:${hash}`;
    },
  };
}
