import type { MCPToolExecutor } from "@hypequery/mcp";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/embed-chat/catalog", () => ({
  embedChatCatalog: vi.fn(() => ({ datasets: [{ name: "shipments" }] })),
  datasetEndpointPath: vi.fn((_d: unknown, dataset: string) =>
    dataset === "shipments" ? "/api/gateway/acme/shipments" : null,
  ),
}));

import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import type { AskDependencies } from "@/lib/embed-chat/ask";
import { EMBED_TOKEN_LIMIT_NOTICE } from "@/lib/embed-chat/loop";
import { ASK_MAX_RESULT_BYTES, ASK_TOOL_NAME, askResult, withAskTool } from "./ask-tool";
import type { McpPrincipalContext } from "./authorization";

const data: MCPToolExecutor = {
  listTools: vi.fn(async () => ({ tools: [{ name: "query_dataset", inputSchema: {} }] })) as never,
  callTool: vi.fn(async () => ({ content: [] })),
  listPrompts: vi.fn(async () => ({ prompts: [] })),
  getPrompt: vi.fn(async () => ({ messages: [] })),
  getManifestHash: () => "manifest",
};

const endUser: McpPrincipalContext = {
  principal: { subject: "user-17", roles: [], scopes: [] },
  projectId: "proj-1",
  actor: { kind: "credential", credentialId: "cred-1" },
  tenantId: "northwind",
  endUser: {
    subject: "user-17",
    permissionSetId: "ps-1",
    permission: { shipments: { dimensions: ["carrier"], measures: ["shipments"] } } as never,
    constraints: [{ filter: "team", operator: "eq", value: "a" }] as never,
  },
};
const member: McpPrincipalContext = {
  principal: { subject: "user-1", roles: ["analyst"], scopes: [] },
  projectId: "proj-1",
  actor: { kind: "session", userId: "user-1" },
};

type Message = { stop_reason: string; content: unknown[] };

function fakeClient(responses: Message[]) {
  const stream = vi.fn(() => {
    const message = responses.shift()!;
    return {
      async *[Symbol.asyncIterator]() {
        for (const block of message.content as Array<{ type: string; text?: string }>) {
          if (block.type === "text")
            yield { type: "content_block_delta", delta: { type: "text_delta", text: block.text } };
          else if (block.type === "tool_use")
            yield { type: "content_block_start", content_block: block };
        }
      },
      finalMessage: async () => ({ ...message, usage: { input_tokens: 10, output_tokens: 5 } }),
    };
  });
  return { client: { beta: { messages: { stream } } } as never, stream };
}

const answerUse = (dataset = "shipments") => ({
  type: "tool_use",
  id: "toolu_1",
  name: "run_query",
  input: {
    dataset,
    title: "Shipments by carrier",
    display: "answer",
    query: { measures: ["shipments"], dimensions: ["carrier"] },
  },
});

function setup(
  responses: Message[],
  options: {
    rows?: Record<string, unknown>[];
    refused?: string | null;
    readCustomerContext?: AskDependencies["readCustomerContext"];
  } = {},
) {
  const { client, stream } = fakeClient(responses);
  const usageStore = {
    readChatUsage: vi.fn(async () => ({
      organizationId: "org-1",
      tenantTokens: 0,
      organizationTokens: 0,
    })),
    reserveMessage: vi.fn(async () => options.refused ?? null),
    addChatTokens: vi.fn(async () => ({ tenantTokens: 15, organizationTokens: 15 })),
  };
  const runQuery = vi.fn(async (path: string, body: unknown) => {
    void path;
    void body;
    return Response.json(
      { data: options.rows ?? [{ carrier: "DHL", shipments: 12 }] },
      { headers: { "x-hypequery-request-id": "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f" } },
    );
  });
  const log = vi.fn(async (entry: unknown) => void entry);
  const executor = (principal: McpPrincipalContext = endUser) =>
    withAskTool(data, {
      principal,
      snapshot: { deployment: { datasets: [] } } as never,
      target: projectProtocolTarget("acme"),
      request: new Request("https://acme.hypequery.app/mcp", { method: "POST" }),
      now: () => new Date("2026-12-01T12:00:00Z"),
      dependencies: {
        client,
        usageStore: usageStore as never,
        checkAiCredit: async () => null,
        readPermissionSet: async () => ({ modelTier: "standard", limits: {} }),
        readCustomerContext:
          options.readCustomerContext ?? (async () => ({ allCustomers: null, customer: null })),
        meter: () => async () => undefined,
        assistantLog: { write: log },
        runQuery,
      },
    });
  return { executor, stream, usageStore, runQuery, log };
}

describe("MCP ask", () => {
  it("is offered to an end user's connection only", async () => {
    const { executor } = setup([]);
    const names = async (principal: McpPrincipalContext) =>
      (await executor(principal).listTools()).tools.map((tool) => tool.name);
    expect(await names(endUser)).toEqual(["query_dataset", ASK_TOOL_NAME]);
    expect(await names(member)).toEqual(["query_dataset"]);
    expect(await names({ ...endUser, endUser: undefined })).toEqual(["query_dataset"]);
  });

  it("answers with the assistant's text, each answer's rows and its chart", async () => {
    const { executor, runQuery, usageStore } = setup([
      { stop_reason: "tool_use", content: [answerUse()] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "DHL leads." }] },
    ]);

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "Which carrier leads?" });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      text: "DHL leads.",
      answers: [
        {
          title: "Shipments by carrier",
          dataset: "shipments",
          chart: expect.objectContaining({ type: "bar", x: "carrier", y: ["shipments"] }),
          rowCount: 1,
          rows: [{ carrier: "DHL", shipments: 12 }],
          requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
        },
      ],
    });
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify(result.structuredContent) },
    ]);
    // The query ran at the dataset's own endpoint, as the end user.
    expect(runQuery).toHaveBeenCalledWith("/api/gateway/acme/shipments", {
      measures: ["shipments"],
      dimensions: ["carrier"],
    });
    // One message, reserved for the connection's own end user and tenant.
    expect(usageStore.reserveMessage).toHaveBeenCalledTimes(1);
    expect(usageStore.reserveMessage).toHaveBeenCalledWith(
      { projectId: "proj-1", tenantKey: "northwind", subject: "user-17" },
      "org-1",
      { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
      expect.any(Date),
    );
  });

  it("never runs a dataset outside the permission set", async () => {
    const { executor, runQuery } = setup([
      { stop_reason: "tool_use", content: [answerUse("payroll")] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "I can't see payroll." }] },
    ]);

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "Payroll?" });

    expect(runQuery).not.toHaveBeenCalled();
    expect(result.structuredContent).toEqual({ text: "I can't see payroll.", answers: [] });
  });

  it("caps each answer's rows", async () => {
    const rows = Array.from({ length: 80 }, (_, index) => ({
      carrier: `C${index}`,
      shipments: index,
    }));
    const { executor } = setup(
      [
        { stop_reason: "tool_use", content: [answerUse()] },
        { stop_reason: "end_turn", content: [{ type: "text", text: "Many carriers." }] },
      ],
      { rows },
    );

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "All carriers?" });
    const [answer] = (result.structuredContent as { answers: Record<string, unknown>[] }).answers;

    expect(answer).toMatchObject({ rowCount: 80, showingFirst: 50 });
    expect((answer!.rows as unknown[]).length).toBe(50);
  });

  it("halves the rows until the whole result fits", () => {
    const wide = Array.from({ length: 50 }, (_, index) => ({ label: "x".repeat(1_000), index }));
    const result = askResult("Text.", [
      { title: "Wide", dataset: "d", chart: { type: "table" }, rowCount: 50, rows: wide },
    ]);
    expect(result.content[0]!.text.length).toBeLessThanOrEqual(ASK_MAX_RESULT_BYTES);
    expect(result.structuredContent.answers[0]).toMatchObject({ showingFirst: 25 });
  });

  it("measures the result in bytes, not characters", () => {
    const wide = Array.from({ length: 50 }, (_, index) => ({ label: "\u65e5".repeat(400), index }));
    const result = askResult("Text.", [
      { title: "Wide", dataset: "d", chart: { type: "table" }, rowCount: 50, rows: wide },
    ]);
    expect(Buffer.byteLength(result.content[0]!.text)).toBeLessThanOrEqual(ASK_MAX_RESULT_BYTES);
  });

  it("says when the turn stopped at a token cap after an answer", async () => {
    const { executor, usageStore } = setup([{ stop_reason: "tool_use", content: [answerUse()] }]);
    usageStore.addChatTokens.mockResolvedValue({
      tenantTokens: Number.MAX_SAFE_INTEGER,
      organizationTokens: Number.MAX_SAFE_INTEGER,
    });

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "Which carrier leads?" });

    expect(result.structuredContent).toMatchObject({
      answers: [{ title: "Shipments by carrier" }],
      notice: EMBED_TOKEN_LIMIT_NOTICE,
    });
  });

  it("says when the turn failed after an answer, and keeps the answer", async () => {
    const { executor } = setup([
      { stop_reason: "tool_use", content: [answerUse()] },
      { stop_reason: "max_tokens", content: [{ type: "text", text: "DHL lea" }] },
    ]);

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "Which carrier leads?" });

    expect(result.structuredContent).toMatchObject({
      answers: [{ title: "Shipments by carrier" }],
      notice: "The answer was too long. Try a narrower question.",
    });
  });

  it("logs a question that fails before the model runs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { executor, log } = setup([], {
      readCustomerContext: async () => {
        throw new Error("db");
      },
    });

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "Which carrier leads?" });

    expect(result).toMatchObject({ isError: true });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ status: 500 }));
  });

  it("refuses with the embed's usage limit before the model runs", async () => {
    const { executor, stream, log } = setup([], { refused: "user-messages" });

    const result = await executor().callTool(ASK_TOOL_NAME, { question: "Again?" });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          category: "budget",
          retryable: false,
          reason: "HQ_CLOUD_EMBED_USAGE_LIMIT",
          message: expect.stringContaining("today's message limit"),
          retryAfterSeconds: 12 * 60 * 60,
        },
      },
    });
    expect(stream).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 429,
        outcome: "rejected",
        errorCode: "HQ_CLOUD_EMBED_USAGE_LIMIT:user-messages",
      }),
    );
  });

  it("takes only a question: no tenant, subject or anything else from the arguments", async () => {
    const { executor, stream, usageStore } = setup([]);

    for (const args of [{}, { question: "" }, { question: "Hi", tenantId: "contoso" }]) {
      const result = await executor().callTool(ASK_TOOL_NAME, args);
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { error: { reason: "HQ_CLOUD_ASK_INVALID" } },
      });
    }
    expect(stream).not.toHaveBeenCalled();
    expect(usageStore.reserveMessage).not.toHaveBeenCalled();
  });

  it("passes every other tool through", async () => {
    const { executor } = setup([]);
    await executor().callTool("query_dataset", { dataset: "shipments" });
    expect(data.callTool).toHaveBeenCalledWith(
      "query_dataset",
      { dataset: "shipments" },
      undefined,
    );
  });
});
