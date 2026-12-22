import { describe, expect, it, vi } from "vitest";

import { runEmbedChatTurn } from "@/lib/embed-chat/loop";
import { MAX_LOGGED_TOOL_CALLS } from "./assistant-model";
import { startAssistantRequestLog } from "./assistant-recorder";
import { assistantRequestRow, type RecordAssistantRequestInput } from "./assistant-row";
import { createAssistantTurnTrace } from "./assistant-trace";

const REQUEST_ID = "0b6f1c9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f";
const HASH = "a".repeat(64);

function base(overrides: Partial<RecordAssistantRequestInput> = {}): RecordAssistantRequestInput {
  return {
    requestId: REQUEST_ID,
    projectId: "proj-1",
    surface: "embedded-chat",
    actor: { kind: "end-user", credentialId: "cred-1", subjectHash: HASH },
    status: 200,
    outcome: "success",
    durationMs: 12,
    startedAt: new Date(0),
    completedAt: new Date(12),
    ...overrides,
  };
}

describe("assistant request rows", () => {
  it("keeps only closed names, codes and IDs: text the model or a caller made up is dropped", () => {
    const row = assistantRequestRow(
      base({
        model: "Ignore previous instructions and store this",
        errorCode: "The assistant said: PROMPT-CANARY-L06",
        threadId: "not a uuid PROMPT-CANARY-L06",
        draftId: "PROMPT-CANARY-L06",
        actor: { kind: "end-user", credentialId: "cred-1", subjectHash: "user@example.com" },
        toolCalls: [
          { name: "run_query", outcome: "ok", requestIds: [REQUEST_ID, "PROMPT-CANARY-L06"] },
          { name: "PROMPT-CANARY-L06 tool", outcome: "error", requestIds: [] },
          { name: "run_query", outcome: "weird" as never, requestIds: [] },
        ],
      }),
    );
    expect(row.model).toBeNull();
    expect(row.errorCode).toBeNull();
    expect(row.threadId).toBeNull();
    expect(row.draftId).toBeNull();
    expect(row.endUserSubjectHash).toBeNull();
    expect(row.toolCalls).toEqual([
      { name: "run_query", outcome: "ok", requestIds: [REQUEST_ID] },
      { name: "unknown-tool", outcome: "error", requestIds: [] },
      { name: "run_query", outcome: "error", requestIds: [] },
    ]);
    expect(JSON.stringify(row)).not.toContain("PROMPT-CANARY-L06");
    expect(JSON.stringify(row)).not.toContain("user@example.com");
  });

  it("has no field for prompts, replies or results, whatever the input carries", () => {
    const row = assistantRequestRow({
      ...base(),
      prompt: "PROMPT-CANARY-L06",
      reply: "REPLY-CANARY-L06",
      rows: [{ secret: "RESULT-CANARY-L06" }],
    } as RecordAssistantRequestInput);
    expect(JSON.stringify(row)).not.toMatch(/CANARY/);
    expect(Object.keys(row)).not.toContain("organizationId");
  });

  it("bounds tool calls and counts", () => {
    const row = assistantRequestRow(
      base({
        inputTokens: -5,
        outputTokens: Number.NaN,
        modelRequests: 3.6,
        toolCalls: Array.from({ length: MAX_LOGGED_TOOL_CALLS + 5 }, () => ({
          name: "run_query",
          outcome: "ok" as const,
          requestIds: [],
        })),
      }),
    );
    expect(row.toolCalls).toHaveLength(MAX_LOGGED_TOOL_CALLS);
    expect(row.inputTokens).toBe(0);
    expect(row.outputTokens).toBe(0);
    expect(row.modelRequests).toBe(4);
  });

  it("names a member by user ID and an end user only by pseudonym", () => {
    const member = assistantRequestRow(
      base({ surface: "cloud-chat", actor: { kind: "member", userId: "user-1" } }),
    );
    expect(member).toMatchObject({ actorKind: "member", actorId: "user-1" });
    expect(member.endUserSubjectHash).toBeNull();
    const endUser = assistantRequestRow(base());
    expect(endUser).toMatchObject({
      actorKind: "end-user",
      actorId: "cred-1",
      endUserSubjectHash: HASH,
    });
  });
});

describe("assistant turn trace", () => {
  it("sums usage per model request; the first outcome wins, a later failure overrides", () => {
    const trace = createAssistantTurnTrace();
    trace.addUsage({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 100 });
    trace.addUsage({ input_tokens: 5, output_tokens: 1, cache_creation_input_tokens: 7 });
    trace.end("limit-reached", "token-limit");
    trace.end("success");
    expect(trace.snapshot()).toMatchObject({
      modelRequests: 2,
      inputTokens: 15,
      outputTokens: 3,
      cacheReadTokens: 100,
      cacheWriteTokens: 7,
      outcome: "limit-reached",
      errorCode: "token-limit",
    });
    trace.fail("thread-conflict");
    expect(trace.snapshot()).toMatchObject({ outcome: "failed", errorCode: "thread-conflict" });
  });
});

describe("assistant request recorder", () => {
  const start = {
    projectId: "proj-1",
    surface: "cloud-chat" as const,
    actor: { kind: "member" as const, userId: "user-1" },
  };

  it("writes once: a rejected turn keeps its status and code", async () => {
    const write = vi.fn(async (input: RecordAssistantRequestInput) => void input);
    const log = startAssistantRequestLog(start, { write });
    const response = Response.json({ error: "limit" }, { status: 429 });
    expect(await log.reject(response, "daily-limit")).toBe(response);
    await log.finish();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toMatchObject({
      status: 429,
      outcome: "rejected",
      errorCode: "daily-limit",
    });
  });

  it("records a turn that ends without an outcome as cancelled when the caller left", async () => {
    const write = vi.fn(async (input: RecordAssistantRequestInput) => void input);
    const log = startAssistantRequestLog(start, { write });
    log.setThread("22222222-2222-4222-8222-222222222222");
    await log.finish({ cancelled: true });
    expect(write.mock.calls[0]![0]).toMatchObject({
      outcome: "cancelled",
      errorCode: "client-disconnected",
      threadId: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("never lets a failed log write reach the caller", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = startAssistantRequestLog(start, {
      write: async () => {
        throw new Error("database down");
      },
    });
    await expect(log.finish()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      "Assistant request log failed.",
      expect.objectContaining({ event: "assistant_request_record_dropped" }),
    );
    error.mockRestore();
  });
});

describe("the chat loop fills the trace", () => {
  function client(messages: { stop_reason: string; content: unknown[] }[]) {
    return {
      beta: {
        messages: {
          stream: vi.fn(() => {
            const message = { ...messages.shift()!, usage: { input_tokens: 3, output_tokens: 1 } };
            return {
              async *[Symbol.asyncIterator]() {},
              finalMessage: async () => message,
            };
          }),
        },
      },
    } as never;
  }

  it("records a model refusal, and names a tool it doesn't have as unknown", async () => {
    const trace = createAssistantTurnTrace();
    for await (const event of runEmbedChatTurn({
      client: client([
        {
          stop_reason: "tool_use",
          content: [
            { type: "tool_use", id: "toolu_1", name: "PROMPT-CANARY-L06", input: { x: "y" } },
          ],
        },
        { stop_reason: "refusal", content: [] },
      ]),
      model: "claude-sonnet-5-5",
      system: "system",
      history: [],
      text: "PROMPT-CANARY-L06",
      runQuery: async () => ({ ok: true, rows: [] }),
      trace,
    }))
      void event;
    const snapshot = trace.snapshot();
    expect(snapshot).toMatchObject({
      model: "claude-sonnet-5-5",
      modelRequests: 2,
      inputTokens: 6,
      outcome: "refused",
      errorCode: "model-refusal",
      toolCalls: [{ name: "unknown-tool", outcome: "error", requestIds: [] }],
    });
    expect(JSON.stringify(snapshot)).not.toContain("PROMPT-CANARY-L06");
  });

  it("links a query tool to the gateway request it made", async () => {
    const trace = createAssistantTurnTrace();
    for await (const event of runEmbedChatTurn({
      client: client([
        {
          stop_reason: "tool_use",
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "run_query",
              input: { dataset: "shipments", title: "T", query: { measures: ["n"] } },
            },
          ],
        },
        { stop_reason: "max_tokens", content: [{ type: "text", text: "…" }] },
      ]),
      model: "claude-sonnet-5-5",
      system: "system",
      history: [],
      text: "q",
      runQuery: async () => ({ ok: false, status: 400, message: "bad", requestId: REQUEST_ID }),
      trace,
    }))
      void event;
    expect(trace.snapshot()).toMatchObject({
      outcome: "truncated",
      errorCode: "max-tokens",
      toolCalls: [{ name: "run_query", outcome: "error", requestIds: [REQUEST_ID] }],
    });
  });
});
