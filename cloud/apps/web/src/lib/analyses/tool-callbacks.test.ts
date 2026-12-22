import { describe, expect, it, vi } from "vitest";
import type { AnalysisDocument } from "./document";
import { bindAnalysisTools, type StoredAnalysisDocument } from "./tool-callbacks";

const tile = { title: "Shipments", dataset: "shipments", query: { measures: ["shipments"] } };

function adapter(overrides: Record<string, unknown> = {}) {
  let saved: StoredAnalysisDocument | null = null;
  const base = {
    list: vi.fn(async () => []),
    read: vi.fn(async () => saved),
    problem: vi.fn(async () => null as string | null),
    atCap: vi.fn(async () => false),
    create: vi.fn(async (document: AnalysisDocument) => {
      saved = { id: "a1", title: document.title, revision: 1, document };
      return saved;
    }),
    save: vi.fn(async (id: string, document: AnalysisDocument, revision: number) =>
      saved && saved.revision === revision
        ? (saved = { id, title: document.title, revision: revision + 1, document })
        : ("stale" as const),
    ),
    created: vi.fn(async () => {}),
    updated: vi.fn(async () => {}),
    refusals: {
      notFound: "none",
      stale: "stale",
      atCap: "full",
      invalid: (issue: { message: string } | undefined) => `invalid: ${issue?.message}`,
      moved: (current: number, read: number) => `moved ${read}->${current}`,
    },
    ...overrides,
  };
  return base;
}

describe("the analysis tool binder", () => {
  it("creates, then updates at the revision the model read", async () => {
    const store = adapter();
    const tools = bindAnalysisTools(store);
    expect(await tools.create("Ops", [tile])).toEqual({
      ok: true,
      analysisId: "a1",
      title: "Ops",
      revision: 1,
    });
    expect(store.created).toHaveBeenCalledOnce();
    expect(await tools.update("a1", 2, [{ op: "rename", title: "Ops 2" }])).toEqual({
      ok: false,
      message: "moved 2->1",
    });
    expect(await tools.update("a1", 1, [{ op: "rename", title: "Ops 2" }])).toMatchObject({
      ok: true,
      revision: 2,
    });
    expect(store.updated).toHaveBeenCalledOnce();
    expect(await tools.get("a1")).toMatchObject({ id: "a1", revision: 2 });
  });

  it("refuses in order: invalid, the product's problem, then the cap", async () => {
    const problem = vi.fn(async () => "not on Published");
    const atCap = vi.fn(async () => true);
    const tools = bindAnalysisTools(adapter({ problem, atCap }));
    expect(await tools.create("", [tile])).toMatchObject({ ok: false });
    expect(problem).not.toHaveBeenCalled();
    expect(await tools.create("Ops", [tile])).toEqual({ ok: false, message: "not on Published" });
    expect(atCap).not.toHaveBeenCalled();
    problem.mockResolvedValue(null as never);
    expect(await tools.create("Ops", [tile])).toEqual({ ok: false, message: "full" });
  });

  it("stops at the write budget", async () => {
    const tools = bindAnalysisTools(adapter({ writeBudget: { max: 1, message: "enough" } }));
    expect(await tools.create("Ops", [tile])).toMatchObject({ ok: true });
    expect(await tools.create("Ops", [tile])).toEqual({ ok: false, message: "enough" });
    expect(await tools.update("a1", 1, [{ op: "rename", title: "x" }])).toEqual({
      ok: false,
      message: "enough",
    });
  });

  it("saves what the product prepares on update, and returns its coverage", async () => {
    const prepareUpdate = vi.fn(async (document: AnalysisDocument) => ({
      document: { ...document, title: "Prepared" },
      filterCoverage: [],
      warnings: ["dropped"],
    }));
    const store = adapter({ prepareUpdate });
    const tools = bindAnalysisTools(store);
    expect(await tools.create("Ops", [tile])).not.toHaveProperty("filterCoverage");
    expect(prepareUpdate).not.toHaveBeenCalled();
    expect(await tools.update("a1", 1, [{ op: "rename", title: "Ops 2" }])).toMatchObject({
      ok: true,
      title: "Prepared",
      document: { title: "Prepared" },
      filterCoverage: [],
      warnings: ["dropped"],
    });
    expect(prepareUpdate.mock.calls[0]?.[0]).toMatchObject({ title: "Ops 2" });
    expect(store.save.mock.calls[0]?.[1]).toMatchObject({ title: "Prepared" });
  });

  it("names a missing document and a lost race", async () => {
    const tools = bindAnalysisTools(
      adapter({
        read: vi.fn(async (id: string) =>
          id === "a1"
            ? {
                id,
                title: "t",
                revision: 1,
                document: { version: 1, title: "t", tiles: [], filters: [] },
              }
            : null,
        ),
        save: vi.fn(async () => "stale" as const),
      }),
    );
    expect(await tools.update("zz", 1, [{ op: "rename", title: "x" }])).toEqual({
      ok: false,
      message: "none",
    });
    expect(await tools.update("a1", 1, [{ op: "rename", title: "x" }])).toEqual({
      ok: false,
      message: "stale",
    });
  });
});
