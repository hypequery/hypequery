import type { MCPToolExecutor } from "@hypequery/mcp";
import { describe, expect, it, vi } from "vitest";

import { createConnectorExecutor } from "./executor";
import { createCustomerConnectorExecutor, CUSTOMER_EXTRA_TOOLS } from "./customer";
import { DATA_TOOLS } from "./tools";
import type { OperationDefinition } from "@/lib/operations/define";
import { z } from "zod";

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/projects/project-target", () => ({}));
vi.mock("@/lib/mcp/target-executor", () => ({}));

const target = { protocolName: "acme:analytics" } as never;
const principal = { projectId: "p1", tenantId: "northwind" } as never;

function dataExecutor(): MCPToolExecutor & { callTool: ReturnType<typeof vi.fn> } {
  return {
    listTools: async () => ({
      tools: DATA_TOOLS.map((name) => ({ name, inputSchema: { type: "object" as const } })),
    }),
    callTool: vi.fn(async () => ({ content: [{ type: "text" as const, text: "ok" }] })),
    listPrompts: async () => ({ prompts: [] }),
    getPrompt: async () => ({ messages: [] }),
    getManifestHash: () => "h",
  };
}

const operation = {
  name: "projects.list",
  summary: "List projects.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects" },
  input: z.object({}),
  output: z.object({}),
  errors: [],
  handler: async () => ({}),
} as unknown as OperationDefinition;

describe("tools per grant kind", () => {
  it("gives a customer grant the data tools only, with no project argument", async () => {
    const executor = createCustomerConnectorExecutor({ target, principal, data: dataExecutor() });
    const { tools } = await executor.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([...DATA_TOOLS]);
    expect(JSON.stringify(tools)).not.toContain('"project"');
    expect((await executor.listPrompts()).prompts).toEqual([]);
    // Nothing else is added here; feedback wraps this executor in the route.
    expect(CUSTOMER_EXTRA_TOOLS).toEqual([]);
  });

  it("gives a member grant management tools as well", async () => {
    const member = createConnectorExecutor({
      request: new Request("http://localhost:3000/mcp"),
      actor: {
        userId: "u",
        organizationId: "o",
        organizationSlug: "o",
        role: "owner",
        via: "oauth",
      },
      scopes: ["data:read", "manage:read"],
      signal: new AbortController().signal,
      operations: [operation],
      drafts: { tools: [], run: async () => ({ content: "", isError: false }) },
    });
    const names = (await member.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("projects_list");
  });

  it("refuses management tools for a customer and never lets an argument choose the project", async () => {
    const data = dataExecutor();
    const executor = createCustomerConnectorExecutor({ target, principal, data });
    const refused = await executor.callTool("projects_list", {});
    expect(refused.isError).toBe(true);
    expect(data.callTool).not.toHaveBeenCalled();
    await executor.callTool("query_dataset", { project: "globex", dataset: "orders" });
    expect(data.callTool).toHaveBeenCalledWith("query_dataset", { dataset: "orders" }, undefined);
  });

  it("serves a registered extra tool, such as feedback", async () => {
    const run = vi.fn(async () => ({ content: [{ type: "text" as const, text: "thanks" }] }));
    const executor = createCustomerConnectorExecutor({
      target,
      principal,
      data: dataExecutor(),
      extraTools: [{ tool: { name: "hypequery_feedback", inputSchema: { type: "object" } }, run }],
    });
    expect((await executor.listTools()).tools.map((tool) => tool.name)).toContain(
      "hypequery_feedback",
    );
    await executor.callTool("hypequery_feedback", { message: "hi" });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ args: { message: "hi" }, principal, target }),
    );
  });
});
