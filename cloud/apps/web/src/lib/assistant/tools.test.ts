import { describe, expect, it, vi } from "vitest";
import type { AnalysisToolCallbacks } from "@/lib/analyses/tools";
// No mocks: the registry and the loop load without a database (the embedded chat relies on it).
import { runTool, toolsFor } from "./tools";
import type { ChatMode } from "./chat-types";
import { runDashboardTool } from "./tool-run";

const names = (mode: ChatMode) => toolsFor(mode).map((spec) => spec.tool.name);
const published = {
  kind: "published",
  contract: { datasets: [] },
  businessProfile: {},
} as unknown as ChatMode;
const embed = (analyses: boolean): ChatMode => ({
  kind: "embed",
  model: "claude-sonnet-5-5",
  system: "sys",
  ...(analyses ? { analyses: {} as never } : {}),
});

describe("tool registry surfaces", () => {
  it("gives the embedded chat only run_query, plus analyses when enabled", () => {
    expect(names(embed(false))).toEqual(["run_query"]);
    expect(names(embed(true))).toEqual([
      "run_query",
      "list_analyses",
      "get_analysis",
      "create_analysis",
      "update_analysis",
    ]);
  });

  it("never offers the app's chats the end user's analysis tools", () => {
    // Production has the same tool names, bound to the project's dashboards.
    const analyses = toolsFor(published).filter((spec) => spec.tool.name === "list_analyses");
    expect(analyses.map((spec) => spec.run)).toEqual([runDashboardTool]);
    expect(names(published)).toContain("run_query");
    expect(names(published)).toContain("ask_user");
  });

  it("refuses the app's tools in the embedded chat with the embed's wording", async () => {
    const outcome = await runTool(
      { id: "t", name: "ask_user", input: { questions: [] } },
      embed(true),
      {},
      { contract: null },
    );
    expect(outcome).toEqual({
      content:
        "The tool input was invalid. Use run_query with a catalog dataset, a title and a query.",
      isError: true,
      events: [],
    });
  });
});

describe("open_analysis", () => {
  const id = "6f1c2a52-4b7e-4c8e-9a43-0d4b5f2a9e11";
  const dashboards = (found: boolean) => {
    const get = vi.fn(async (analysisId: string) =>
      found
        ? {
            id: analysisId,
            revision: 7,
            document: { version: 1, title: "MRR overview", tiles: [], filters: [] },
          }
        : null,
    );
    const callbacks = { get } as unknown as AnalysisToolCallbacks;
    return { get, context: { dashboards: { callbacks, drain: () => [] } } };
  };
  const open = (mode: ChatMode, context: Parameters<typeof runTool>[2], input: unknown) =>
    runTool({ id: "t", name: "open_analysis", input }, mode, context, { contract: null });

  it("is offered only in Production's chat, which has the pane", () => {
    expect(names(published)).toContain("open_analysis");
    expect(names(embed(true))).not.toContain("open_analysis");
    expect(names({ kind: "draft" } as unknown as ChatMode)).not.toContain("open_analysis");
  });

  it("opens the dashboard at its current revision with the dashboard event, changing nothing", async () => {
    const { get, context } = dashboards(true);
    const outcome = await open(published, context, { analysisId: id });
    expect(get).toHaveBeenCalledWith(id);
    expect(outcome.isError).toBe(false);
    expect(outcome.events).toEqual([
      {
        type: "dashboard",
        change: {
          action: "opened",
          dashboardId: id,
          title: "MRR overview",
          revision: 7,
          summary: [],
        },
      },
    ]);
  });

  it("refuses an id the member can't read, or an invalid input, with get_analysis's access", async () => {
    const missing = dashboards(false);
    expect(await open(published, missing.context, { analysisId: id })).toMatchObject({
      isError: true,
      events: [],
    });
    const { get, context } = dashboards(true);
    for (const input of [{}, { analysisId: "not-a-uuid" }, { analysisId: id, revision: 1 }])
      expect(await open(published, context, input)).toMatchObject({ isError: true, events: [] });
    expect(get).not.toHaveBeenCalled();
    // A chat without the member's dashboards can't open one.
    expect(await open(published, {}, { analysisId: id })).toMatchObject({ isError: true });
  });

  it("says so, and sends nothing, when the dashboard is already open beside the chat", async () => {
    const { context } = dashboards(true);
    const beside = { ...published, dashboard: { id, title: "MRR overview" } } as ChatMode;
    const outcome = await open(beside, context, { analysisId: id });
    expect(outcome.isError).toBe(false);
    expect(outcome.content).toContain("already open");
    expect(outcome.events).toEqual([]);
  });
});
