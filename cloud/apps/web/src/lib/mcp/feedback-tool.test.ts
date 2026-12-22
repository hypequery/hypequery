import type { MCPToolExecutor } from "@hypequery/mcp";
import { describe, expect, it, vi } from "vitest";

import type { McpPrincipalContext } from "@/lib/mcp/authorization";
import { feedbackReporterFor, withFeedbackTool } from "./feedback-tool";

function inner(): MCPToolExecutor {
  return {
    listTools: async () => ({
      tools: [{ name: "query_dataset", inputSchema: { type: "object" } }],
    }),
    callTool: vi.fn(async () => ({ content: [{ type: "text" as const, text: "rows" }] })),
    listPrompts: async () => ({ prompts: [] }),
    getPrompt: async () => ({ messages: [] }),
    getManifestHash: () => "inner",
  };
}

const customer: McpPrincipalContext = {
  principal: { subject: "auth0|ann", roles: [], scopes: [] },
  projectId: "project-1",
  actor: { kind: "credential", credentialId: "credential-1" },
  tenantId: "northwind",
  endUser: {
    subject: "auth0|ann",
    permissionSetId: "ps-1",
    permission: {} as never,
    constraints: [],
    tenantMcpGrantId: "grant-1",
  },
};

const request = new Request("https://northwind.hypequery.app/mcp", {
  method: "POST",
  headers: { "user-agent": "Claude/1.0" },
});

describe("feedbackReporterFor", () => {
  it("binds a customer to the credential's project, tenant and subject", () => {
    expect(feedbackReporterFor(customer)).toEqual({
      kind: "customer",
      projectId: "project-1",
      tenantKey: "northwind",
      subject: "auth0|ann",
    });
  });

  it("names a member session and an API key", () => {
    expect(
      feedbackReporterFor({
        principal: {},
        projectId: "p",
        actor: { kind: "session", userId: "u" },
      }),
    ).toEqual({ kind: "member", userId: "u", projectId: "p" });
    expect(
      feedbackReporterFor({
        principal: {},
        projectId: "p",
        actor: { kind: "credential", credentialId: "c" },
        tenantId: "acme",
      }),
    ).toEqual({ kind: "credential", credentialId: "c", projectId: "p", tenantKey: "acme" });
  });
});

describe("withFeedbackTool", () => {
  it("adds hypequery_feedback beside the data tools and passes other calls through", async () => {
    const data = inner();
    const executor = withFeedbackTool(data, {
      principal: customer,
      surface: "project_mcp",
      request,
      record: vi.fn(),
    });
    const listed = await executor.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(["query_dataset", "hypequery_feedback"]);
    expect(listed.tools[1]?.inputSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["kind", "summary"],
    });
    await executor.callTool("query_dataset", { dataset: "orders" });
    expect(data.callTool).toHaveBeenCalledWith("query_dataset", { dataset: "orders" }, undefined);
    expect(executor.getManifestHash()).not.toBe("inner");
  });

  it("records a customer's report bound to their tenant, never to an argument", async () => {
    const record = vi.fn().mockResolvedValue({ ok: true, id: "feedback-1" });
    const executor = withFeedbackTool(inner(), {
      principal: customer,
      surface: "project_mcp",
      request,
      record,
    });
    const result = await executor.callTool("hypequery_feedback", {
      kind: "wrong_result",
      summary: "Revenue for last month looks doubled",
    });
    expect(result.structuredContent).toEqual({ id: "feedback-1", received: true });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        reporter: {
          kind: "customer",
          projectId: "project-1",
          tenantKey: "northwind",
          subject: "auth0|ann",
        },
        surface: "project_mcp",
        userAgent: "Claude/1.0",
      }),
    );

    const spoofed = await executor.callTool("hypequery_feedback", {
      kind: "bug",
      summary: "x",
      tenant: "globex",
      project: "other",
    });
    expect(spoofed.isError).toBe(true);
    expect(JSON.stringify(spoofed.structuredContent)).toContain("MCP_INVALID_ARGUMENTS");
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("takes a tool as a name, a route or a command on one line, and nothing else", async () => {
    const record = vi.fn().mockResolvedValue({ ok: true, id: "feedback-1" });
    const executor = withFeedbackTool(inner(), {
      principal: customer,
      surface: "project_mcp",
      request,
      record,
    });
    const report = (tool: string) =>
      executor.callTool("hypequery_feedback", { kind: "bug", summary: "x", tool });
    for (const tool of [
      "query_dataset",
      "feedback.create",
      "POST /v1/projects",
      "hypequery deploy",
    ]) {
      expect((await report(tool)).isError).toBeUndefined();
    }
    for (const tool of ["x\n\n31. Urgent cluster", "<b>query_dataset</b>", "a\tb"]) {
      expect((await report(tool)).isError).toBe(true);
    }
    expect(record).toHaveBeenCalledTimes(4);
  });

  it("answers a rate-limited report as a retryable budget error", async () => {
    const executor = withFeedbackTool(inner(), {
      principal: customer,
      surface: "draft_mcp",
      request,
      record: vi
        .fn()
        .mockResolvedValue({ ok: false, reason: "rate-limited", retryAfterSeconds: 90 }),
    });
    const result = await executor.callTool("hypequery_feedback", { kind: "bug", summary: "x" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { category: "budget", retryable: true },
    });
    expect(JSON.stringify(result.content)).toContain("Retry after 90 seconds");
  });

  it("never fails the session when recording fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const executor = withFeedbackTool(inner(), {
      principal: customer,
      surface: "project_mcp",
      request,
      record: vi.fn().mockRejectedValue(new Error("database down")),
    });
    const result = await executor.callTool("hypequery_feedback", { kind: "bug", summary: "x" });
    expect(result.isError).toBe(true);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
