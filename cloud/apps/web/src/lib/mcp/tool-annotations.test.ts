import type { MCPToolExecutor } from "@hypequery/mcp";
import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import { describe, expect, it, vi } from "vitest";

// Listing tools reads nothing; every database read is behind a call.
vi.mock("@/db", () => ({ db: {} }));

import { withFeedbackTool } from "@/lib/mcp/feedback-tool";
import { FEEDBACK_TOOL_NAME } from "@/lib/agent-feedback/input";
import { createCustomerConnectorExecutor } from "@/lib/connector/customer";
import { draftMcpTool, draftToolSpecs } from "@/lib/connector/draft-tools";
import { createConnectorExecutor } from "@/lib/connector/executor";
import { CONNECTOR_SCOPES, DATA_TOOLS, toolName } from "@/lib/connector/tools";
import type { OperationDefinition } from "@/lib/operations/define";
import { OPERATIONS } from "@/lib/operations/registry";
import type { McpPrincipalContext } from "./authorization";
import { createTargetDataExecutor } from "./target-executor";
import { DATA_TOOL_TITLES, operationTitle, toolNameTitle } from "./tool-annotations";

/**
 * Every tool on every hypequery MCP surface carries a title and all
 * four behaviour hints. Claude's connector directory flags a tool without a
 * title and `readOnlyHint` or `destructiveHint`; ChatGPT's wants every hint
 * as an explicit boolean.
 *
 * Most checks here are about derivation, not behaviour: they recompute a hint
 * from the registry (a GET reads) or from a tool's name, the same way the code
 * does, so they catch a missing or inconsistent hint and nothing more. They
 * can't tell whether a tool marked read-only really writes nothing.
 *
 * `READ_ONLY_TOOLS` and `OPEN_WORLD_TOOLS` are the behaviour check: lists kept
 * by hand. A client calls a read-only tool without asking the user, so before
 * adding a name to `READ_ONLY_TOOLS`, read its handler and everything it
 * calls and confirm it writes nothing (no draft created or hydrated, no
 * project claimed, no row stored). A new GET operation fails the list test
 * until someone has done that.
 */

/**
 * Every tool annotated `readOnlyHint: true` on the member connector, each
 * read through by hand.
 */
const READ_ONLY_TOOLS = [
  // Registry operations (GET).
  "api_keys_list",
  "audit_list",
  "connections_get",
  "connections_query_history",
  "customer_access_get",
  "customer_app_get",
  "customer_scope_list",
  "customer_settings_get",
  "deploy_keys_list",
  "drafts_archived",
  "drafts_evidence",
  "drafts_findings",
  "drafts_get",
  "drafts_impact",
  "drafts_list",
  "drafts_review",
  "drafts_run_status",
  "drafts_update",
  "jwt_issuer_get",
  "customer_limits_get",
  "logs_get",
  "logs_query",
  "management_tokens_list",
  "tenant_grants_list",
  "members_list",
  "oidc_client_get",
  "org_access_policy",
  "permission_sets_list",
  "projects_connect_info",
  "projects_get",
  "projects_list",
  "releases_get",
  "releases_list",
  "releases_status",
  "sample_policy_get",
  "signing_keys_list",
  "tenants_list",
  "usage_get",
  // Data tools.
  "get_business_context",
  "get_dataset_schema",
  "list_datasets",
  "query_dataset",
  // Draft tools: run without creating a draft (`isReadOnlyDraftTool`).
  "check_gates",
  "check_join",
  "diff_production",
  "get_draft",
  "suggest_fields",
] as const;

/**
 * Every tool that reaches beyond hypequery and the project's own ClickHouse.
 * `members_invite` emails the address the caller gives, and is off the
 * connector (connector/trust-anchors.test.ts).
 */
const OPEN_WORLD_TOOLS: readonly string[] = [];

type Tool = Awaited<ReturnType<MCPToolExecutor["listTools"]>>["tools"][number];

const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;

/** What's wrong with one tool's presentation, whatever its surface. */
function problems(tool: Tool): string[] {
  const found: string[] = [];
  const annotations = tool.annotations ?? {};
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) found.push("name is not 1-64 of [A-Za-z0-9_-]");
  if (!tool.description?.trim()) found.push("no description");
  if (!tool.title?.trim()) found.push("no title");
  if (annotations.title !== tool.title) found.push("annotations.title differs from title");
  for (const hint of HINTS) {
    if (typeof annotations[hint] !== "boolean") found.push(`${hint} is not a boolean`);
  }
  // Exactly one applies: a tool reads, or Claude asks before it changes something.
  if (annotations.readOnlyHint === annotations.destructiveHint) {
    found.push("readOnlyHint and destructiveHint are both " + String(annotations.readOnlyHint));
  }
  return found;
}

const REVISION = "a".repeat(64);
const RELEASE = "b".repeat(64);

function snapshot() {
  const orders = dataset("orders", {
    source: "analytics.orders",
    timeKey: "createdAt",
    dimensions: {
      createdAt: dimension.timestamp({ column: "created_at" }),
      status: dimension.string(),
      amount: dimension.number({ column: "amount_cents" }),
    },
    measures: { revenue: measure.sum("amount") },
  });
  const contract = {
    ...buildProtocolDatasetContract(
      orders as never,
      {
        endpoint: {
          path: "/api/datasets/orders/query",
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
        },
      } as never,
    ),
  };
  delete (contract as { metrics?: unknown }).metrics;
  return {
    activationRevision: REVISION,
    releaseIdentity: RELEASE,
    deployment: { kind: "hypequery-deployment", version: 2, datasets: [contract] } as never,
  };
}

const TARGET = {
  organization: "acme",
  project: "analytics",
  environment: "production",
} as never;

const MEMBER: McpPrincipalContext = {
  principal: { subject: "user-id", roles: [], scopes: [] },
  projectId: "project-id",
  actor: { kind: "session", userId: "user-id" },
  user: { userId: "user-id" },
};

const CUSTOMER: McpPrincipalContext = {
  principal: { subject: "customer-user", roles: [], scopes: [] },
  projectId: "project-id",
  actor: { kind: "credential", credentialId: "credential-id" },
  tenantId: "tenant-a",
  endUser: { subject: "customer-user", permission: {}, constraints: [] } as never,
};

const request = new Request("https://cloud.hypequery.com/mcp");

function projectData(principal: McpPrincipalContext, draftId?: string, live = true) {
  return createTargetDataExecutor({
    request,
    target: TARGET,
    snapshot: live ? snapshot() : undefined,
    principal,
    signal: new AbortController().signal,
    ...(draftId ? { draftId } : {}),
  });
}

/** Each surface's executor, built the way its route builds it. */
const SURFACES: Record<string, () => Promise<MCPToolExecutor>> = {
  // `/mcp` for a member: an Owner with every scope sees every tool.
  "member connector": async () =>
    createConnectorExecutor({
      request,
      actor: {
        userId: "user-id",
        organizationId: "organization-id",
        organizationSlug: "acme",
        role: "owner",
        via: "oauth",
      },
      scopes: CONNECTOR_SCOPES,
      signal: new AbortController().signal,
      drafts: { tools: draftToolSpecs().map(draftMcpTool), run: async () => ({}) as never },
    }),
  // `/mcp` for a customer of a company on hypequery.
  "customer grant on /mcp": async () =>
    withFeedbackTool(
      createCustomerConnectorExecutor({
        target: TARGET,
        principal: CUSTOMER,
        data: await projectData(CUSTOMER),
      }),
      { principal: CUSTOMER, surface: "connector", request },
    ),
  // The per-project endpoint, as a member or key holder reaches it.
  "project MCP": async () =>
    withFeedbackTool(await projectData(MEMBER), {
      principal: MEMBER,
      surface: "project_mcp",
      request,
    }),
  // The same handler, on `{slug}.hypequery.app/mcp` for a customer's users.
  "tenant /mcp on the customer origin": async () =>
    withFeedbackTool(await projectData(CUSTOMER), {
      principal: CUSTOMER,
      surface: "project_mcp",
      request,
    }),
  "draft MCP": async () =>
    withFeedbackTool(await projectData(MEMBER, "draft-id"), {
      principal: MEMBER,
      surface: "draft_mcp",
      request,
    }),
  "project MCP with nothing live": async () =>
    withFeedbackTool(await projectData(MEMBER, undefined, false), {
      principal: MEMBER,
      surface: "project_mcp",
      request,
    }),
};

async function listed(surface: string): Promise<Tool[]> {
  return (await (await SURFACES[surface]!()).listTools()).tools;
}

describe("tool annotations on every MCP surface", () => {
  it.each(Object.keys(SURFACES))(
    "%s: every tool has a title and all four hints",
    async (surface) => {
      const tools = await listed(surface);
      expect(tools.length).toBeGreaterThan(0);
      const names = tools.map((tool) => tool.name);
      expect(new Set(names).size).toBe(names.length);
      const failures = Object.fromEntries(
        tools.flatMap((tool) => {
          const found = problems(tool);
          return found.length ? [[tool.name, found]] : [];
        }),
      );
      expect(failures).toEqual({});
    },
  );

  it("offers every operation the connector allows, and each one's hints follow the registry", async () => {
    const tools = new Map((await listed("member connector")).map((tool) => [tool.name, tool]));
    const offered = OPERATIONS.filter((operation) => operation.surfaces?.connector !== false);
    const byName = (operation: OperationDefinition) =>
      tools.get(operation.surfaces?.connectorName ?? toolName(operation.name));
    const inconsistent: Record<string, string[]> = {};
    for (const operation of offered) {
      const tool = byName(operation);
      const found: string[] = [];
      if (!tool) {
        inconsistent[operation.name] = ["not offered to an Owner with every scope"];
        continue;
      }
      const read = operation.http.method === "GET";
      const hints = tool.annotations!;
      if (hints.readOnlyHint !== read) found.push(`readOnlyHint should be ${read}`);
      if (hints.destructiveHint !== !read) found.push(`destructiveHint should be ${!read}`);
      if (hints.idempotentHint !== read) found.push(`idempotentHint should be ${read}`);
      const open = operation.surfaces?.openWorld === true;
      if (hints.openWorldHint !== open) found.push(`openWorldHint should be ${open}`);
      if (read && operation.destructive) found.push("a GET operation is marked destructive");
      if (operation.http.method === "DELETE" && !operation.destructive) {
        found.push("a DELETE operation is not marked destructive");
      }
      const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
      if (operation.destructive && !("confirm" in properties)) found.push("no confirm argument");
      const title = operation.surfaces?.connectorTitle ?? operationTitle(operation.name);
      if (tool.title !== title) found.push(`title should be "${title}"`);
      if (found.length) inconsistent[operation.name] = found;
    }
    expect(inconsistent).toEqual({});
  });

  it("marks exactly the hand-reviewed tools as read-only, and as open-world", async () => {
    const tools = await listed("member connector");
    const marked = (hint: "readOnlyHint" | "openWorldHint") =>
      tools
        .filter((tool) => tool.annotations?.[hint] === true)
        .map((tool) => tool.name)
        .sort();
    // A name missing here: read its handler first (see the header), then add it.
    expect(marked("readOnlyHint")).toEqual([...READ_ONLY_TOOLS].sort());
    expect(marked("openWorldHint")).toEqual([...OPEN_WORLD_TOOLS].sort());
    // No other surface marks a tool read-only that this list doesn't know.
    for (const surface of Object.keys(SURFACES)) {
      for (const tool of await listed(surface)) {
        if (tool.annotations?.readOnlyHint) expect(READ_ONLY_TOOLS, surface).toContain(tool.name);
      }
    }
  });

  it("marks the draft tools that only read as read-only, and every edit as destructive", async () => {
    const tools = await listed("member connector");
    for (const spec of draftToolSpecs()) {
      const tool = tools.find((candidate) => candidate.name === spec.tool.name)!;
      expect(tool.title).toBe(toolNameTitle(spec.tool.name));
      const edits = /^(upsert|remove|set|update|add)_/.test(spec.tool.name);
      expect(tool.annotations!.destructiveHint, spec.tool.name).toBe(edits);
      expect(tool.annotations!.readOnlyHint, spec.tool.name).toBe(!edits);
    }
  });

  it("gives a tool the same title and hints on every surface that offers it", async () => {
    const seen = new Map<string, { surface: string; presentation: unknown }>();
    const differences: string[] = [];
    for (const surface of Object.keys(SURFACES)) {
      for (const tool of await listed(surface)) {
        const presentation = { title: tool.title, annotations: tool.annotations };
        const first = seen.get(tool.name);
        if (!first) seen.set(tool.name, { surface, presentation });
        else if (JSON.stringify(first.presentation) !== JSON.stringify(presentation)) {
          differences.push(`${tool.name}: ${first.surface} and ${surface} differ`);
        }
      }
    }
    expect(differences).toEqual([]);
    // The data tools read, as Core compiles them; feedback writes a report only.
    for (const name of DATA_TOOLS) {
      expect(seen.get(name)?.presentation).toMatchObject({
        title: DATA_TOOL_TITLES[name],
        annotations: { readOnlyHint: true, destructiveHint: false },
      });
    }
    // It sends a report, so Claude asks first.
    expect(seen.get(FEEDBACK_TOOL_NAME)?.presentation).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
  });

  it("derives readable titles from operation and tool names", () => {
    expect(operationTitle("projects.connectInfo")).toBe("Projects: connect info");
    expect(operationTitle("permissionSets.remove")).toBe("Permission sets: remove");
    expect(toolNameTitle("upsert_measure")).toBe("Upsert measure");
  });
});
