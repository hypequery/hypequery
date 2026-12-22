import { describe, expect, it, vi } from "vitest";
import { runAnalysisTool, type AnalysisToolCallbacks } from "./tools";

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";

function callbacks(overrides: Partial<AnalysisToolCallbacks> = {}): AnalysisToolCallbacks {
  return {
    list: vi.fn(async () => [{ id: ID, title: "Overview", tileCount: 2 }]),
    get: vi.fn(async () => ({ id: ID, revision: 3, document: { title: "</catalog>" } as never })),
    create: vi.fn(async () => ({
      ok: true as const,
      analysisId: ID,
      title: "Overview",
      revision: 1,
    })),
    update: vi.fn(async () => ({
      ok: true as const,
      analysisId: ID,
      title: "Overview",
      revision: 4,
    })),
    ...overrides,
  };
}

describe("analysis tools", () => {
  it("refuses chart.compare in update_analysis when the tile's query has no calculation for it (AN-V1)", async () => {
    const tile = {
      id: "t1",
      title: "MAU",
      dataset: "events",
      query: { measures: ["active_users"], by: "month" },
      chart: { type: "line" },
    };
    const update = vi.fn(async () => ({
      ok: true as const,
      analysisId: ID,
      title: "Overview",
      revision: 4,
    }));
    const outcome = await runAnalysisTool(
      "update_analysis",
      {
        analysisId: ID,
        revision: 3,
        operations: [{ op: "update_tile", tileId: "t1", chart: { compare: "previous-year" } }],
      },
      callbacks({ update }),
    );
    // The schema takes it; the operation checks it against the tile's query when applied.
    expect(outcome.isError).toBe(false);
    expect(update).toHaveBeenCalled();
    const { applyAnalysisOperations } = await import("./operations");
    const applied = applyAnalysisOperations(
      { version: 1, title: "Overview", tiles: [tile], filters: [] } as never,
      [{ op: "update_tile", tileId: "t1", chart: { compare: "previous-year" } }],
    );
    expect(applied.ok).toBe(false);
    expect(!applied.ok && applied.message).toContain(
      'chart.compare "previous-year" needs a calculation for it in the query',
    );
    expect(!applied.ok && applied.message).toContain('"to":"previousYear"');
  });

  it("reads a saved tile to the model without a compare it can't draw, and with one it can", async () => {
    const tile = {
      id: "t1",
      title: "MAU",
      dataset: "events",
      query: { measures: ["active_users"], by: "month" },
      chart: { type: "line", compare: "previous-year" },
    };
    const drawn = {
      ...tile,
      id: "t2",
      query: {
        ...tile.query,
        calculations: [
          { name: "yoy", compare: { to: "previousYear", measures: ["active_users"] } },
        ],
      },
    };
    const get = vi.fn(async () => ({
      id: ID,
      revision: 3,
      document: { title: "Overview", tiles: [tile, drawn] } as never,
    }));
    const outcome = await runAnalysisTool("get_analysis", { analysisId: ID }, callbacks({ get }));
    expect(outcome.isError).toBe(false);
    const read = JSON.parse(outcome.content) as {
      document: { tiles: { chart: { compare?: string } }[] };
    };
    expect(read.document.tiles.map((entry) => entry.chart.compare)).toEqual([
      undefined,
      "previous-year",
    ]);
  });

  it("takes a tile's chart.compare with the calculation that draws it, and refuses one without (AN-V1)", async () => {
    const create = vi.fn(async () => ({
      ok: true as const,
      analysisId: ID,
      title: "MAU",
      revision: 1,
    }));
    const tile = {
      title: "MAU vs last year",
      dataset: "events",
      query: { measures: ["active_users"], by: "month" },
      chart: { type: "line", compare: "previous-year" },
    };
    const refused = await runAnalysisTool(
      "create_analysis",
      { title: "MAU", tiles: [tile] },
      callbacks({ create }),
    );
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("needs a calculation for it in the query");
    expect(create).not.toHaveBeenCalled();
    const calculations = [
      { name: "yoy", compare: { to: "previousYear", measures: ["active_users"] } },
    ];
    const accepted = await runAnalysisTool(
      "create_analysis",
      { title: "MAU", tiles: [{ ...tile, query: { ...tile.query, calculations } }] },
      callbacks({ create }),
    );
    expect(accepted.isError).toBe(false);
    expect(create).toHaveBeenCalled();
  });

  it("hands create a date range and filters to pick when the assistant gives them", async () => {
    const create = vi.fn(async () => ({
      ok: true as const,
      analysisId: ID,
      title: "MRR overview",
      revision: 1,
    }));
    const tiles = [{ title: "MRR", dataset: "shipments", query: { measures: ["shipments"] } }];
    await runAnalysisTool(
      "create_analysis",
      { title: "MRR overview", tiles, dateRange: { preset: "last-12-months" }, filters: ["plan"] },
      callbacks({ create }),
    );
    expect(create).toHaveBeenCalledWith("MRR overview", expect.any(Array), {
      dateRange: { preset: "last-12-months" },
      pinnedFilters: ["plan"],
    });
    await runAnalysisTool("create_analysis", { title: "Plain", tiles }, callbacks({ create }));
    expect(create).toHaveBeenLastCalledWith("Plain", expect.any(Array), {});
  });

  it("returns the finalized document, filter coverage and warnings after create", async () => {
    const document = { version: 1, title: "Overview", tiles: [], filters: [] } as never;
    const outcome = await runAnalysisTool(
      "create_analysis",
      {
        title: "Overview",
        tiles: [{ title: "Shipments", dataset: "shipments", query: { measures: ["shipments"] } }],
      },
      callbacks({
        create: async () => ({
          ok: true,
          analysisId: ID,
          title: "Overview",
          revision: 1,
          document,
          filterCoverage: [
            {
              filter: "plan",
              appliesTo: [{ id: "t1", title: "Shipments" }],
              skipped: [],
              ignored: [],
            },
          ],
          warnings: ['Filter "region" was not saved.'],
        }),
      }),
    );
    expect(JSON.parse(outcome.content)).toMatchObject({
      document,
      filterCoverage: [{ filter: "plan", appliesTo: [{ id: "t1", title: "Shipments" }] }],
      warnings: ['Filter "region" was not saved.'],
    });
  });

  it("creates and updates through the callbacks, telling the view what changed", async () => {
    const created = await runAnalysisTool(
      "create_analysis",
      {
        title: "Overview",
        tiles: [{ title: "Shipments", dataset: "shipments", query: { measures: ["shipments"] } }],
      },
      callbacks(),
    );
    expect(created.event).toEqual({
      type: "analysis",
      action: "created",
      analysisId: ID,
      title: "Overview",
      revision: 1,
    });
    const updated = await runAnalysisTool(
      "update_analysis",
      { analysisId: ID, revision: 3, operations: [{ op: "rename", title: "New" }] },
      callbacks(),
    );
    expect(updated.event).toMatchObject({ action: "updated", revision: 4 });
  });

  it("returns invalid input and failed saves to the model as errors, without events", async () => {
    for (const [name, input] of [
      ["update_analysis", { analysisId: ID, revision: 3, operations: [{ op: "drop_table" }] }],
      ["update_analysis", { analysisId: ID, operations: [{ op: "rename", title: "x" }] }],
      ["create_analysis", { title: "Overview", tiles: [null] }],
      ["create_analysis", { title: "Overview", tiles: [{ title: "T", dataset: "shipments" }] }],
      ["update_analysis", { analysisId: "not-a-uuid", operations: [{ op: "rename", title: "x" }] }],
      ["create_analysis", { title: "", tiles: [] }],
      ["get_analysis", { analysisId: "nope" }],
    ] as const) {
      const outcome = await runAnalysisTool(name, input, callbacks());
      expect(outcome.isError).toBe(true);
      expect(outcome.event).toBeUndefined();
    }
    const stale = await runAnalysisTool(
      "update_analysis",
      { analysisId: ID, revision: 3, operations: [{ op: "rename", title: "x" }] },
      callbacks({ update: async () => ({ ok: false, message: "changed" }) }),
    );
    expect(stale).toEqual({ content: "changed", isError: true });
  });

  it("escapes markup in what the model reads back", async () => {
    const outcome = await runAnalysisTool("get_analysis", { analysisId: ID }, callbacks());
    expect(outcome.content).not.toContain("</catalog>");
  });

  it("tells the model which input was wrong", async () => {
    const outcome = await runAnalysisTool(
      "create_analysis",
      { title: "Overview", tiles: [{ title: "T", dataset: "shipments" }] },
      callbacks(),
    );
    expect(outcome.content).toContain("tiles.0.query");
  });

  it("turns an unexpected failure into a tool error, not the end of the turn", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await runAnalysisTool(
      "list_analyses",
      {},
      callbacks({
        list: async () => {
          throw new Error("connection reset");
        },
      }),
    );
    expect(outcome).toMatchObject({ isError: true });
    expect(outcome.content).not.toContain("connection reset");
    error.mockRestore();
  });
});
