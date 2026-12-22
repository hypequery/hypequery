import { describe, expect, it, vi } from "vitest";
import { MAX_ANALYSIS_WRITES_PER_TURN } from "@/lib/analyses/tool-callbacks";
import { analysisToolCallbacks } from "./analysis-callbacks";

const OWNER = { projectId: "proj-1", tenantKey: "northwind", subject: "user-17" };
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const DEPLOYMENT = {
  datasets: [
    {
      name: "shipments",
      endpoint: {},
      dimensions: [{ name: "region" }, { name: "carrier" }],
      measures: [{ name: "shipments" }, { name: "revenue" }],
      filters: [
        { name: "region", field: "region", operators: ["eq", "in"] },
        { name: "carrier", field: "carrier", operators: ["eq", "in"] },
      ],
      relationships: [],
    },
  ],
};
/** Revenue and carrier are hidden from this user. */
const PERMISSION = { shipments: { dimensions: ["region"], measures: ["shipments"] } };

const storedTile = (id: string, measure = "shipments") => ({
  id,
  title: `Tile ${id}`,
  dataset: "shipments",
  query: { measures: [measure] },
  chart: { type: "kpi" as const },
});

function setup(
  document: Record<string, unknown> = { version: 1, title: "Overview", tiles: [], filters: [] },
) {
  const store = {
    MAX_ANALYSES_PER_OWNER: 200,
    countAnalyses: vi.fn(async () => 0),
    listAnalyses: vi.fn(async () => []),
    readAnalysis: vi.fn(async () => ({ id: ID, title: "Overview", document, revision: 3 })),
    createAnalysis: vi.fn(async (_o, doc) => ({ id: ID, title: doc.title, revision: 1 })),
    saveAnalysis: vi.fn(async (_o, _id, doc) => ({ id: ID, title: doc.title, revision: 4 })),
  };
  return {
    store,
    callbacks: analysisToolCallbacks({
      owner: OWNER,
      permission: PERMISSION as never,
      deployment: DEPLOYMENT as never,
      store: store as never,
    }),
  };
}

const tile = (dataset = "shipments", measure = "shipments") => ({
  title: "T",
  dataset,
  query: { measures: [measure] },
});

describe("assistant analysis callbacks", () => {
  it("refuses a shared filter on a field the user can't see, as their own saves do", async () => {
    const { callbacks, store } = setup({
      version: 1,
      title: "Overview",
      tiles: [storedTile("t1")],
      filters: [],
    });
    const hidden = [{ filter: "carrier", operator: "eq", value: "DHL" }];
    const update = await callbacks.update(ID, 3, [{ op: "set_filters", filters: hidden }] as never);
    expect(update).toMatchObject({ ok: false });
    expect(update.ok === false && update.message).toContain("shared filter");
    expect(store.saveAnalysis).not.toHaveBeenCalled();
    // A visible one is fine.
    const visible = [{ filter: "region", operator: "eq", value: "EMEA" }];
    expect(
      await callbacks.update(ID, 3, [{ op: "set_filters", filters: visible }] as never),
    ).toMatchObject({ ok: true });
  });

  it("creates as the assistant, only from datasets and fields the user can see", async () => {
    const { callbacks, store } = setup();
    expect(await callbacks.create("Overview", [tile()])).toMatchObject({ ok: true, revision: 1 });
    expect(store.createAnalysis).toHaveBeenCalledWith(
      OWNER,
      expect.objectContaining({ title: "Overview" }),
      "assistant",
    );
    expect(await callbacks.create("Overview", [tile("invoices")])).toMatchObject({ ok: false });
    const hidden = await callbacks.create("Overview", [tile("shipments", "revenue")]);
    expect(hidden).toMatchObject({ ok: false });
    expect(hidden.ok === false && hidden.message).toContain("isn't available");
    expect(store.createAnalysis).toHaveBeenCalledTimes(1);
  });

  it("saves only at the revision the model read, so a user's edit in between is never overwritten", async () => {
    const { callbacks, store } = setup();
    expect(await callbacks.update(ID, 3, [{ op: "rename", title: "Renamed" }])).toMatchObject({
      ok: true,
      title: "Renamed",
    });
    expect(store.saveAnalysis).toHaveBeenCalledWith(OWNER, ID, expect.anything(), 3, "assistant");

    // The model read revision 2; the user has since saved revision 3.
    const behind = await callbacks.update(ID, 2, [{ op: "set_filters", filters: [] }]);
    expect(behind).toMatchObject({ ok: false });
    expect(behind.ok === false && behind.message).toContain("revision 3");
    expect(store.saveAnalysis).toHaveBeenCalledTimes(1);

    store.saveAnalysis.mockResolvedValueOnce("stale" as never);
    expect(await callbacks.update(ID, 3, [{ op: "rename", title: "x" }])).toMatchObject({
      ok: false,
    });
  });

  it("lets an edit keep tiles that already drifted, but names any tile it adds outside the set", async () => {
    const drifted = {
      version: 1,
      title: "Overview",
      tiles: [storedTile("old", "revenue")],
      filters: [],
    };
    const { callbacks } = setup(drifted);
    expect(await callbacks.update(ID, 3, [{ op: "rename", title: "Renamed" }])).toMatchObject({
      ok: true,
    });
    const added = await callbacks.update(ID, 3, [
      {
        op: "add_tile",
        tile: { title: "Carriers", dataset: "shipments", query: { dimensions: ["carrier"] } },
      },
    ]);
    expect(added.ok === false && added.message).toContain('"Carriers"');
    const changed = await callbacks.update(ID, 3, [
      { op: "update_tile", tileId: "old", title: "Still revenue" },
    ]);
    expect(changed.ok === false && changed.message).toContain("old");
  });

  it("stops after a few saves in one turn", async () => {
    const { callbacks, store } = setup();
    for (let index = 0; index < MAX_ANALYSIS_WRITES_PER_TURN; index++) {
      expect(await callbacks.create("Overview", [tile()])).toMatchObject({ ok: true });
    }
    expect(await callbacks.create("Overview", [tile()])).toMatchObject({ ok: false });
    expect(await callbacks.update(ID, 3, [{ op: "rename", title: "x" }])).toMatchObject({
      ok: false,
    });
    expect(store.createAnalysis).toHaveBeenCalledTimes(MAX_ANALYSIS_WRITES_PER_TURN);
  });

  it("respects the per-user cap", async () => {
    const { callbacks, store } = setup();
    store.countAnalyses.mockResolvedValueOnce(200);
    expect(await callbacks.create("Overview", [tile()])).toMatchObject({ ok: false });
    expect(store.createAnalysis).not.toHaveBeenCalled();
  });
});
