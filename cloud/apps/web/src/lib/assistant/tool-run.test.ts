import { describe, expect, it, vi } from "vitest";

// Only run_query is exercised; nothing here reaches the database or auth.
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: () => ({}) }));
vi.mock("@/lib/control-plane/access", () => ({}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({}));

import type { Stage } from "./tool-run";
import { runTool, toolsFor } from "./tools";
import type { ChatMode } from "./chat-types";

const mode = {
  kind: "published",
  contract: { datasets: [] },
  businessProfile: {},
} as unknown as ChatMode;
const use = (id: string) => ({
  id,
  name: "run_query",
  input: { dataset: "events", title: "WAU", query: { measures: ["active_users"] } },
});

describe("run_query when the query service is down", () => {
  it("says so once, shows the banner, and doesn't call the service again this turn", async () => {
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 503,
      message: "Executor unavailable.",
    }));
    const stage: Stage = { contract: null };
    const context = { projectId: "env", userId: "user", runQuery };
    const first = await runTool(use("a"), mode, context, stage);
    expect(first.isError).toBe(true);
    expect(first.content).toContain("Don't call run_query again in this turn");
    expect(first.events).toEqual([{ type: "queries-unavailable" }]);
    const second = await runTool(use("b"), mode, context, stage);
    expect(second.events).toEqual([]);
    expect(runQuery).toHaveBeenCalledTimes(1);
  });
});

describe("run_query when the query is wrong", () => {
  it("returns the failure without the outage banner and lets later queries run", async () => {
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 400,
      message: "The semantic query is invalid.",
      category: "input-invalid" as const,
      code: "HQ_SEMANTIC_INPUT_INVALID",
    }));
    const stage: Stage = { contract: null };
    const context = { projectId: "env", userId: "user", runQuery };
    const first = await runTool(use("a"), mode, context, stage);
    expect(first.isError).toBe(true);
    expect(first.content).toContain("input-invalid");
    expect(first.events).toEqual([]);
    await runTool(use("b"), mode, context, stage);
    expect(runQuery).toHaveBeenCalledTimes(2);
  });

  it("gives the step the failure's category, code and request ID", async () => {
    const requestId = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 400,
      message: "Unknown field.",
      category: "input-invalid" as const,
      code: "HQ_FIELD_UNKNOWN",
      path: "dimensions[0]",
      requestId,
    }));
    const outcome = await runTool(
      use("a"),
      mode,
      { projectId: "env", userId: "user", runQuery },
      { contract: null },
    );
    expect(outcome.failure).toEqual({
      category: "input-invalid",
      code: "HQ_FIELD_UNKNOWN",
      requestId,
    });
  });

  it("gives an outage's step its code too, beside the banner", async () => {
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 503,
      message: "Executor unavailable.",
      category: "executor-unavailable" as const,
      code: "HQ_EXECUTOR_UNAVAILABLE",
    }));
    const outcome = await runTool(
      use("a"),
      mode,
      { projectId: "env", userId: "user", runQuery },
      { contract: null },
    );
    expect(outcome.events).toEqual([{ type: "queries-unavailable" }]);
    expect(outcome.failure).toEqual({
      category: "executor-unavailable",
      code: "HQ_EXECUTOR_UNAVAILABLE",
    });
  });

  it("shows the turn record every attempt, the refused and the invalid ones included", async () => {
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 400,
      message: "Unknown measure.",
      code: "HQ_UNKNOWN_FIELD",
    }));
    const observeQuery = vi.fn();
    const stage: Stage = { contract: null };
    const context = { projectId: "env", userId: "user", runQuery, observeQuery };
    await runTool(use("a"), mode, context, stage);
    await runTool(
      { id: "b", name: "run_query", input: { dataset: "events" } },
      mode,
      context,
      stage,
    );
    expect(observeQuery).toHaveBeenCalledTimes(2);
    expect(observeQuery.mock.calls[0]![0]).toMatchObject({
      toolUseId: "a",
      display: "answer",
      dataset: "events",
      title: "WAU",
      query: { measures: ["active_users"] },
      outcome: { ok: false, code: "HQ_UNKNOWN_FIELD" },
    });
    // Invalid input never reaches the gateway, and is still an attempt.
    expect(observeQuery.mock.calls[1]![0]).toMatchObject({
      toolUseId: "b",
      dataset: "events",
      invalid: expect.any(String),
    });
    expect(runQuery).toHaveBeenCalledTimes(1);
  });
});

describe("the tool registry", () => {
  const draft = (staging?: unknown) =>
    ({
      kind: "draft",
      draftId: "d",
      schema: { tables: [] },
      approval: "auto",
      base: { datasets: [] },
      ...(staging ? { staging } : {}),
    }) as unknown as ChatMode;
  const names = (chat: ChatMode) => toolsFor(chat).map((spec) => spec.tool.name);

  it("offers each chat its own tools: drafts edit, Production reads and proposes", () => {
    // Memory tools are stubbed out in this file; the chat route tests list them too.
    expect(names(mode)).toEqual([
      "get_model",
      "propose_draft",
      "resolve_question",
      "run_query",
      "list_analyses",
      "get_analysis",
      "create_analysis",
      "update_analysis",
      "open_analysis",
      "ask_user",
    ]);
    expect(names(draft())).toContain("upsert_measure");
    expect(names(draft())).not.toContain("propose_draft");
    // Dashboards are built on Production only.
    expect(names(draft())).not.toContain("update_analysis");
    // A draft queries only once it has a staging release.
    expect(names(draft())).not.toContain("run_query");
    expect(names(draft({ datasets: [] }))).toContain("run_query");
  });

  it("refuses a tool the chat doesn't offer instead of running it", async () => {
    const outcome = await runTool(
      { id: "x", name: "upsert_measure", input: {} },
      mode,
      { projectId: "env", userId: "user" },
      { contract: null },
    );
    expect(outcome).toEqual({
      content: "The tool upsert_measure isn't available in this chat.",
      isError: true,
      events: [],
    });
  });
});

describe("resolve_question and run_query's interpretation", () => {
  const published = {
    kind: "published",
    releaseIdentity: "release-xp02",
    contract: {
      datasets: [
        {
          name: "events",
          dimensions: [{ name: "plan", type: "string", label: "Plan" }],
          measures: [
            {
              name: "active_users",
              aggregation: "countDistinct",
              label: "Active users",
              synonyms: ["WAU"],
              filters: [],
            },
          ],
          filters: [],
        },
      ],
    },
    businessProfile: {},
  } as unknown as ChatMode;

  it("reads the question, records it, and checks the candidates the query cites", async () => {
    const recordEvent = vi.fn();
    const observeQuery = vi.fn();
    const stage: Stage = { contract: null };
    const context = {
      projectId: "env",
      userId: "user",
      recordEvent,
      observeQuery,
      runQuery: async () => ({ ok: true as const, rows: [{ active_users: 3 }] }),
    };
    const resolved = await runTool(
      { id: "r1", name: "resolve_question", input: { question: "WAU by plan" } },
      published,
      context,
      stage,
    );
    expect(resolved.isError).toBe(false);
    const read = JSON.parse(resolved.content);
    expect(read.phrases.map((phrase: { phrase: string }) => phrase.phrase)).toEqual([
      "WAU",
      "plan",
    ]);
    expect(read.phrases[0].candidates[0]).toMatchObject({
      id: "field:events.active_users",
      matchedBy: "synonym",
    });
    expect(recordEvent).toHaveBeenCalledWith(
      "resolver",
      expect.objectContaining({ toolUseId: "r1", resolution: expect.any(Object) }),
    );

    const query = use("q");
    const cite = (candidate: string) => ({
      ...query,
      input: {
        ...query.input,
        interpretation: { phrases: [{ phrase: "WAU", candidate }] },
      },
    });
    await runTool(cite("field:events.active_users"), published, context, stage);
    expect(observeQuery.mock.calls[0]![0].interpretationCheck).toEqual({ status: "valid" });
    // An id the resolver never offered is recorded, and the query still runs.
    const unknown = await runTool(cite("field:events.made_up"), published, context, stage);
    expect(unknown.isError).toBe(false);
    expect(observeQuery.mock.calls[1]![0].interpretationCheck).toEqual({
      status: "invalid",
      unknownCandidates: ["field:events.made_up"],
    });
    await runTool(use("plain"), published, context, stage);
    expect(observeQuery.mock.calls[2]![0].interpretationCheck).toEqual({ status: "absent" });
  });
});

describe("run_query answers in the Production chat", () => {
  it("keeps inspect queries out of the answer transcript", async () => {
    const result = await runTool(
      { ...use("probe"), input: { ...use("probe").input, display: "inspect" } },
      mode,
      {
        projectId: "env",
        userId: "user",
        runQuery: async () => ({ ok: true as const, rows: [{ active_users: 12 }] }),
      },
      { contract: null },
    );
    expect(result).toMatchObject({ isError: false, events: [] });
    expect(JSON.parse(result.content).rows).toEqual([{ active_users: 12 }]);
  });

  it("name the request their numbers came from", async () => {
    const requestId = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ active_users: 12 }],
      requestId,
    }));
    const result = await runTool(
      use("a"),
      mode,
      { projectId: "env", userId: "user", runQuery },
      { contract: null },
    );
    expect(result.events).toEqual([
      expect.objectContaining({
        type: "answer",
        answer: expect.objectContaining({ answerId: "a", requestId }),
      }),
    ]);
  });
});
