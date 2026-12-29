import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { MCPToolError, createMCPErrorResponse, type MCPToolExecutor } from "@hypequery/mcp";

import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { publicAppOrigin } from "@/lib/config/public-origin";
import { can } from "@/lib/organizations/capabilities";
import type { McpPrincipalContext } from "@/lib/mcp/authorization";
import { createTargetDataExecutor } from "@/lib/mcp/target-executor";
import type { OperationActor, OperationDefinition } from "@/lib/operations/define";
import { OperationError, type ErrorEnvelope } from "@/lib/operations/errors";
import { OPERATIONS } from "@/lib/operations/registry";
import { newRequestId, operationFailure, runOperation } from "@/lib/operations/run";
import { resolveProjectTarget } from "@/lib/projects/project-target";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { connectorPrompts, getConnectorPrompt } from "./prompts";
import {
  BUSINESS_CONTEXT_TOOL,
  connectorTools,
  toolScopes,
  type ConnectorScope,
  type ConnectorTool,
} from "./tools";

type CallResult = Awaited<ReturnType<MCPToolExecutor["callTool"]>>;

export interface ConnectorExecutorInput {
  readonly request: Request;
  readonly actor: OperationActor;
  /** What the client was granted; the member's role still limits every call. */
  readonly scopes: readonly ConnectorScope[];
  readonly signal: AbortSignal;
  readonly operations?: readonly OperationDefinition[];
  /** Injected in tests; the real ones read the database. */
  readonly dataExecutor?: (input: {
    readonly target: ProvisionedDeploymentTarget;
    readonly principal: McpPrincipalContext;
  }) => Promise<MCPToolExecutor>;
  /** The assistant's draft tools; injected in tests. Absent: loaded from the registry. */
  readonly drafts?: DraftTools;
}

/** Lists and runs draft tools for one member. */
export type DraftTools = {
  readonly tools: readonly Tool[];
  readonly run: (input: {
    readonly name: string;
    readonly args: Record<string, unknown>;
    readonly target: ProvisionedDeploymentTarget;
    readonly actor: OperationActor;
    readonly requestId: string;
  }) => Promise<{ readonly content: string; readonly isError: boolean }>;
};

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

function failed(envelope: ErrorEnvelope): CallResult {
  const { code, message, hint } = envelope.error;
  return {
    isError: true,
    content: [{ type: "text", text: `Error [${code}]: ${message} Next: ${hint}` }],
    structuredContent: envelope,
  };
}

function succeeded(result: unknown): CallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result as Record<string, unknown>,
  };
}

/**
 * The member a connector call acts as, on one project's data: the same
 * principal an app session gets on that project's MCP endpoint. No roles or
 * scopes of its own and no tenant. A member who may read across customers is
 * listed and can run the tenant-scoped datasets over every customer (decision
 * 0022 §6); anyone else isn't offered them.
 */
function memberPrincipal(
  actor: OperationActor,
  target: ProvisionedDeploymentTarget,
): McpPrincipalContext {
  return {
    principal: { subject: actor.userId, roles: [], scopes: [] },
    projectId: target.project.id,
    actor: { kind: "session", userId: actor.userId },
    user: { userId: actor.userId },
    // The member's own Claude reads across customers, like the app's chat (decision
    // 0022 §6). The role is live; a management token never asks for it.
    allCustomers: actor.via !== "management-token" && can(actor.role, "data:all-customers"),
  };
}

async function projectTarget(actor: OperationActor, project: unknown) {
  if (typeof project !== "string" || !project) {
    throw new OperationError("INVALID_INPUT", "Pass project: a slug from projects_list.", [
      { path: "project", message: "Required" },
    ]);
  }
  const resolution = await resolveProjectTarget(actor.organizationId, project);
  if (resolution.status === "not-found") {
    throw new OperationError(
      "PROJECT_NOT_FOUND",
      `There is no project "${project}" in this organisation.`,
    );
  }
  return resolution.target;
}

async function offersBusinessContext(executor: MCPToolExecutor): Promise<boolean> {
  const { tools } = await executor.listTools();
  return tools.some((tool) => tool.name === BUSINESS_CONTEXT_TOOL);
}

/**
 * The tools a client lists: only those both the grant's scopes and the
 * member's role allow, so an Analyst's client never sees a tool it could only
 * be refused. Connect counts them to say what a new connection can do.
 */
export function grantedConnectorTools(
  role: string,
  scopes: readonly ConnectorScope[],
  operations: readonly OperationDefinition[] = OPERATIONS,
  draftTools: readonly Tool[] = [],
): readonly ConnectorTool[] {
  const granted = new Set(scopes);
  return connectorTools(operations, draftTools).filter(
    (tool) =>
      toolScopes(tool).some((scope) => granted.has(scope)) &&
      (tool.kind === "data" ||
        can(role, tool.kind === "draft" ? "deployment:publish" : tool.operation.capability)),
  );
}

/**
 * One exchange on the member connector: lists the tools the granted scopes
 * allow, and runs each call as the member, through `runOperation` for
 * operations and the project's own data path for queries.
 */
export function createConnectorExecutor(input: ConnectorExecutorInput): MCPToolExecutor {
  const tools = grantedConnectorTools(
    input.actor.role,
    input.scopes,
    input.operations ?? OPERATIONS,
    input.drafts?.tools ?? [],
  );
  const origin = publicAppOrigin(input.request);
  const dataExecutor =
    input.dataExecutor ??
    (async ({ target, principal }) =>
      createTargetDataExecutor({
        request: input.request,
        target: target.target,
        snapshot: await readActiveDeploymentContract(target.target),
        principal,
        signal: input.signal,
      }));

  async function call(tool: ConnectorTool, args: Record<string, unknown>, signal?: AbortSignal) {
    const requestId = newRequestId();
    try {
      if (tool.kind === "operation") {
        return succeeded(
          await runOperation(tool.operation, input.actor, args, {
            requestId,
            origin,
            channel: {
              surface: "connector",
              userAgent: input.request.headers.get("user-agent"),
            },
          }),
        );
      }
      const { project, ...rest } = args;
      const target = await projectTarget(input.actor, project);
      if (tool.kind === "draft") {
        if (!input.drafts) throw new OperationError("INTERNAL", "Draft tools aren't available.");
        // A draft can't be narrowed to what its reader may see, nor written without reading it.
        if (!(await seesEveryDataset(target.project.id, input.actor.userId)))
          throw new OperationError("FORBIDDEN", NEEDS_EVERY_DATASET);
        const outcome = await input.drafts.run({
          name: tool.tool.name,
          args: rest,
          target,
          actor: input.actor,
          requestId,
        });
        return {
          content: [{ type: "text" as const, text: outcome.content }],
          ...(outcome.isError ? { isError: true } : {}),
        };
      }
      const executor = await dataExecutor({
        target,
        principal: memberPrincipal(input.actor, target),
      });
      // Listed for every project; the project's own catalog has it only when
      // its release published business context (`withBusinessContext`).
      if (tool.dataTool === BUSINESS_CONTEXT_TOOL && !(await offersBusinessContext(executor))) {
        return createMCPErrorResponse(
          new MCPToolError(
            "MCP_NOT_FOUND",
            `Project "${target.project.slug}" has no business context.`,
          ),
        );
      }
      return await executor.callTool(tool.dataTool, rest, signal);
    } catch (error) {
      return failed(operationFailure(error, requestId).envelope);
    }
  }

  return {
    async listTools() {
      return { tools: tools.map((entry) => entry.tool) };
    },
    async callTool(name, args, signal) {
      const tool = tools.find((entry) => entry.tool.name === name);
      if (!tool) {
        return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
      }
      return call(tool, args ?? {}, signal);
    },
    async listPrompts() {
      return connectorPrompts(input.scopes);
    },
    async getPrompt(name, args) {
      return getConnectorPrompt(input.scopes, name, args);
    },
    getManifestHash() {
      return tools.map((entry) => entry.tool.name).join(",");
    },
  };
}
