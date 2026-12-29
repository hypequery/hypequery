import { createHash } from "node:crypto";
import { projectAuthorizedDeploymentContract } from "@hypequery/deployment";
import { rehydrateProtocolDatasets } from "@hypequery/datasets";
import { createMCPDiscoveryExecutor, type MCPToolExecutor } from "@hypequery/mcp";
import type { ProtocolBusinessContext } from "@hypequery/protocol";
import type { AnyContract } from "@/lib/contracts";
import type { MemberContract } from "@/lib/control-plane/member-contract";
import {
  MCP_SERVER_INSTRUCTIONS,
  MCP_TOOL_DESCRIPTIONS,
  withAgentGuidance,
} from "./agent-guidance";
import type { DeploymentDataPlanePrincipal } from "@hypequery/deployment";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import { executorSupports } from "@/lib/execution/executor-capabilities";
import { GET_BUSINESS_CONTEXT_TOOL, withBusinessContext } from "./business-context";
import { withExecutorFeatures } from "./executor-features";

/**
 * JSON-RPC code for a caller pinned to a generation that is no longer active.
 *
 * In the implementation-defined server range. It is refused at this layer
 * rather than inside a tool, because the pin governs the whole exchange: the
 * manifest a client is about to use was listed from a contract that has since
 * been replaced.
 */
export const MCP_STALE_CONTRACT_CODE = -32001;

/**
 * What the catalog reads of a caller. `McpPrincipalContext` (mcp/authorization)
 * is one; the publish gate's probe is another.
 */
export interface McpCatalogPrincipal {
  readonly principal: DeploymentDataPlanePrincipal;
  readonly tenantId?: string;
  readonly endUser?: { readonly permission: EmbedPermissionSetDatasets };
  /** A member who reads tenant-scoped datasets across every customer (decision 0022). */
  readonly allCustomers?: boolean;
}

/**
 * True for a member reading across every customer (decision 0022): the flag,
 * and neither a tenant nor an end user, either of which narrows the caller to
 * one customer whatever else it carries. Discovery, its cache key and
 * execution all ask here, so a dataset is listed exactly when it can be run.
 */
export function readsAllCustomers(principal: McpCatalogPrincipal): boolean {
  return (
    principal.allCustomers === true &&
    principal.tenantId === undefined &&
    principal.endUser === undefined
  );
}

/**
 * The immutable generation a manifest was built from.
 *
 * Both identities are content-addressed, so this pair names an exact contract
 * rather than a moment in time. It is the cache key and the provenance stamped
 * into `_meta`, which is what lets a client tell a relist it needs from one it
 * does not.
 */
export interface McpDiscoveryGeneration {
  /** Set for a draft's staging catalog, so it never shares a cache entry with live. */
  readonly draftId?: string;
  readonly activationRevision: string;
  readonly releaseIdentity: string;
  /** Contract 2 or 3; Core's projection and rehydration read either. */
  readonly deployment: AnyContract;
  /** Set when datasets were left out for a member: which are left is part of the cache key. */
  readonly limitedForMember?: true;
  /** Published with the release, so the release identity already names it. */
  readonly businessContext?: ProtocolBusinessContext;
}

/** Changes whenever the prose an agent is given changes, so a cached manifest is relisted. */
const GUIDANCE_HASH = createHash("sha256")
  .update(JSON.stringify({ MCP_TOOL_DESCRIPTIONS, MCP_SERVER_INSTRUCTIONS, schemas: "hosted-v4" }))
  .digest("hex");

/**
 * Keep the current Core discovery compiler while the app exposes datasets only,
 * with the app's agent guidance in place of Core's one-line descriptions.
 *
 * Input and output schemas are Core's, unchanged: `execution.ts` runs every
 * `query_dataset` field Core advertises (including `having` and `timezone`),
 * and hosted results and errors are built in Core's MCP shapes
 * (`execution.ts`, `tool-errors.ts`).
 */
function datasetOnlyExecutor(executor: MCPToolExecutor): MCPToolExecutor {
  const allowedTools = new Set([
    "list_datasets",
    "get_dataset_schema",
    "query_dataset",
    // Listed only when the release published business context (`withBusinessContext`).
    GET_BUSINESS_CONTEXT_TOOL,
  ]);
  return {
    async listTools() {
      const manifest = await executor.listTools();
      return withAgentGuidance({
        ...manifest,
        tools: manifest.tools.filter((tool) => allowedTools.has(tool.name)),
      });
    },
    async callTool(name, args, signal) {
      if (!allowedTools.has(name)) {
        return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
      }
      return executor.callTool(name, args, signal);
    },
    async listPrompts() {
      // Off, and not advertised (see gateway.ts). Core's dataset guide still
      // recommends the removed metric tool, and an app-authored guide would
      // be a third copy of what the server instructions and tool descriptions
      // already put in front of every client's model; a prompt only reaches
      // the model when a user picks it. Per-dataset caveats go in the
      // schema instead.
      return { prompts: [] };
    },
    async getPrompt(name) {
      throw new Error(`Unknown prompt: ${name}`);
    },
    getManifestHash() {
      return createHash("sha256")
        .update(`dataset-only:${GUIDANCE_HASH}:${executor.getManifestHash()}`)
        .digest("hex");
    },
  };
}

/**
 * Builds the executor that answers discovery for one principal.
 *
 * The composition is the one `projectAuthorizedDeploymentContract` documents,
 * and the order matters. The contract is narrowed first, so a target the
 * principal cannot reach is gone before anything enumerates it. The *whole*
 * narrowed contract is then rehydrated — including datasets retained only to
 * support a join — so a relationship still resolves exactly as execution would
 * resolve it. Only `queryable` is handed to the executor, because rehydration
 * and catalog projection enumerate whatever they are given and neither consults
 * an endpoint: a supporting dataset left in that map would disclose its
 * dimensions and measures to a principal with no access to it.
 *
 * Historical metric and named-query declarations were discarded by the stored
 * contract reader before this projection runs.
 */
export function createAuthorizedDiscoveryExecutor(
  generation: McpDiscoveryGeneration,
  principal: McpCatalogPrincipal,
): MCPToolExecutor {
  // An end user's permission set is Core's field-visibility record (RFC 0019):
  // a dataset or field it hides is never offered.
  const { contract, queryable } = projectAuthorizedDeploymentContract(
    generation.deployment,
    principal.principal,
    principal.endUser
      ? {
          visibility: {
            kind: "hypequery-field-visibility",
            version: 1,
            datasets: principal.endUser.permission,
          },
        }
      : undefined,
  );
  const registry = rehydrateProtocolDatasets(contract.datasets);
  // A tenant-required dataset needs a customer to scope to: the caller's
  // tenant, or every customer for a member who may read across them. Without
  // either it could only be refused, so it isn't offered.
  const acrossCustomers = readsAllCustomers(principal);
  const visible = queryable.filter((name) => {
    const endpoint = contract.datasets.find((dataset) => dataset.name === name)?.endpoint;
    return (
      endpoint?.tenant.kind !== "required" || principal.tenantId !== undefined || acrossCustomers
    );
  });

  // Every advertised name comes from the projection, which narrows the same
  // contract this registry was rebuilt from, so a miss is a broken invariant
  // rather than a dataset to skip. Skipping would quietly serve a smaller
  // catalog than the principal is entitled to, and nothing downstream would
  // notice; failing surfaces it as the Core-level inconsistency it would be.
  const datasets = Object.fromEntries(
    visible.map((name) => {
      const rehydrated = registry[name];
      if (!rehydrated) {
        throw new Error(`Authorized dataset "${name}" is missing from the rehydrated catalog.`);
      }
      return [name, rehydrated];
    }),
  );

  const discovery = createMCPDiscoveryExecutor({
    datasets,
    queryableDatasets: visible,
    meta: {
      activationRevision: generation.activationRevision,
      deploymentIdentity: generation.releaseIdentity,
      toolMode: "catalog",
    },
  });

  // Business context is the organisation's own notes for its internal users
  // (members, their agents and API keys). It is never offered to a caller
  // acting for a customer: a tenant-scoped caller, or an end user behind a
  // minted or customer-issued token. Even an internal caller gets it only when
  // it may query some data. The discovery cache keys on exactly this split
  // (tenant or not, permission set or not), so the two never share an entry.
  const internal = principal.tenantId === undefined && principal.endUser === undefined;
  return datasetOnlyExecutor(
    generation.businessContext && internal && visible.length > 0
      ? withBusinessContext(discovery, datasets, generation.businessContext)
      : discovery,
  );
}

/**
 * A catalog with nothing in it, and no provenance to pin.
 *
 * Used when a target has no active release, and when a request somehow reaches
 * discovery without a principal. Both answer the same way, for different
 * reasons that arrive at the same place: there is nothing this caller may see.
 *
 * An empty catalog rather than an error, because a client connecting to a
 * project that has not deployed yet should see an empty tool list — which is
 * true — instead of a failure it will read as the endpoint being broken. No
 * `_meta` is attached, so nothing false is offered to pin against.
 */
function emptyCatalogExecutor(): MCPToolExecutor {
  return datasetOnlyExecutor(createMCPDiscoveryExecutor({ datasets: {} }));
}

/**
 * Resolves one request's executor from the active generation.
 *
 * Kept beside the projection rather than in the route so the fail-closed cases
 * are stated once, in the module that knows what a catalog is.
 */
export function createMcpGatewayExecutor<Principal extends McpCatalogPrincipal>(
  snapshot: MemberContract | undefined,
  principal: Principal | undefined,
  fromCache: (generation: McpDiscoveryGeneration, principal: Principal) => MCPToolExecutor,
  draftId?: string,
): MCPToolExecutor {
  if (!snapshot || !principal) return emptyCatalogExecutor();
  // After the cache: what the running executor supports isn't part of its key.
  const catalog = fromCache(
    {
      ...(draftId ? { draftId } : {}),
      activationRevision: snapshot.activationRevision,
      releaseIdentity: snapshot.releaseIdentity,
      deployment: snapshot.deployment,
      ...(snapshot.limitedForMember ? { limitedForMember: true as const } : {}),
      ...(snapshot.businessContext ? { businessContext: snapshot.businessContext } : {}),
    },
    principal,
  );
  return withExecutorFeatures(catalog, () => executorSupports("relationship-measures"));
}
