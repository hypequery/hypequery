import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedClient } from "./client";
import { embedDashboardSource } from "./embed-dashboard";

afterEach(() => vi.restoreAllMocks());

const saved = {
  id: "a1",
  title: "Revenue",
  document: { tiles: [], filters: [] },
  revision: 2,
  access: "owner",
  sharedAt: null,
  brokenTiles: [],
  brokenFilters: [],
};

describe("embedDashboardSource", () => {
  it("reports a save as saved when the host's callbacks throw", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = {
      saveDashboard: vi.fn(async () => saved),
      duplicateDashboard: vi.fn(async () => ({ ...saved, id: "a2" })),
    } as unknown as EmbedClient;
    const onSaved = vi.fn(() => {
      throw new Error("host bug");
    });
    const source = embedDashboardSource({
      client,
      onEvent: () => {
        throw new Error("host bug");
      },
      answers: undefined as never,
      pageFilters: [],
      allowExport: false,
      onSaved,
    });
    const result = await source.save!("a1", saved.document as never, 1);
    expect(result).toMatchObject({ ok: true, value: { id: "a1", revision: 2 } });
    // Both callbacks still ran, each on its own.
    expect(onSaved).toHaveBeenCalledWith(saved);
    expect(await source.duplicate!("a1")).toEqual({ ok: true, value: { id: "a2" } });
    expect(error).toHaveBeenCalledTimes(3);
  });
});
