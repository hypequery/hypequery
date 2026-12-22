import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ runTool: vi.fn() }));
vi.mock("@/lib/assistant/tools", async (original) => ({
  ...(await original<typeof import("@/lib/assistant/tools")>()),
  runTool: mocks.runTool,
}));

import { draftMcpTool, draftToolSpecs, runDraftTool } from "./draft-tools";

describe("connector draft tools", () => {
  it("offers the assistant's draft tools, without ask_user or run_query", () => {
    const names = draftToolSpecs().map((spec) => spec.tool.name);
    expect(names).toEqual(
      expect.arrayContaining(["get_draft", "upsert_measure", "check_join", "check_gates"]),
    );
    expect(names).not.toContain("ask_user");
    expect(names).not.toContain("run_query");
    // It opens a dashboard in Production chat's pane, which an outside client doesn't have.
    expect(names).not.toContain("open_analysis");
  });

  it("offers drafts.open under build, with the draft tools", async () => {
    const { connectorTools, toolScopes } = await import("./tools");
    const { OPERATIONS } = await import("@/lib/operations/registry");
    const open = connectorTools(OPERATIONS).find((tool) => tool.tool.name === "drafts_open")!;
    expect(toolScopes(open)).toEqual(["build"]);
  });

  it("adds project and an optional draft to each tool, and marks reads and removals", () => {
    const specs = draftToolSpecs();
    const getDraft = draftMcpTool(specs.find((spec) => spec.tool.name === "get_draft")!);
    const remove = draftMcpTool(specs.find((spec) => spec.tool.name === "remove_measure")!);
    expect(getDraft.inputSchema.required).toEqual(["project"]);
    expect(getDraft.inputSchema.properties).toHaveProperty("draft");
    expect(getDraft.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(remove.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it("measures a join in the same stage before adding the relationship", async () => {
    const stages: unknown[] = [];
    mocks.runTool.mockImplementation(async (use: { name: string }, _mode, _context, stage) => {
      stages.push(stage);
      if (use.name === "check_join") stage.joinChecks = [{ measured: true }];
      return { content: `${use.name} ok`, isError: false, events: [] };
    });
    const input = {
      dataset: "orders",
      name: "customer",
      kind: "belongsTo",
      target: "customers",
      from: "customer_id",
      to: "id",
      queryable: true,
    };

    const outcome = await runDraftTool("upsert_relationship", input, {} as never, {}, "req_1");

    expect(mocks.runTool.mock.calls.map(([use]) => use.name)).toEqual([
      "check_join",
      "upsert_relationship",
    ]);
    expect(mocks.runTool.mock.calls[0]![0].input).toEqual({
      dataset: "orders",
      from: "customer_id",
      target: "customers",
      to: "id",
    });
    expect(stages[0]).toBe(stages[1]);
    expect(outcome).toMatchObject({ isError: false });
    expect(outcome.content).toContain("check_join: check_join ok");
  });
});
