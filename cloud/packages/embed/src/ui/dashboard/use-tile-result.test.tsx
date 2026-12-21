// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { AnalysisTile } from "./lib/document";
import type { TileResult } from "./lib/tile-result";
import { forgetTileResults, tileRunKey, useTileResult } from "./use-tile-result";

afterEach(cleanup);

const tile = {
  id: "t1",
  title: "Revenue by plan",
  dataset: "orders",
  query: { measures: ["revenue", "orders"], dimensions: ["plan", "region"] },
  chart: { type: "pivot", x: "plan", series: "region", y: ["revenue"] },
} as unknown as AnalysisTile;

describe("tileRunKey", () => {
  it("changes with the chart's measures, which a transformed pivot reads", () => {
    const other = { ...tile, chart: { ...tile.chart, y: ["orders"] } } as AnalysisTile;
    expect(JSON.stringify(tileRunKey(other))).not.toBe(JSON.stringify(tileRunKey(tile)));
  });

  it("changes with the tile's comparison, which the server runs from", () => {
    const compared = { ...tile, compare: "previous-year" } as AnalysisTile;
    expect(JSON.stringify(tileRunKey(compared))).not.toBe(JSON.stringify(tileRunKey(tile)));
  });
});

describe("forgetTileResults", () => {
  it("drops the results a source kept, so the tile runs again", async () => {
    const result: TileResult = { rows: [], notes: [] };
    const runTile = vi.fn(async () => result);
    const render = () =>
      renderHook(() => useTileResult({ run: { kind: "preview" }, tile, enabled: true, runTile }));
    const first = render();
    await waitFor(() => expect(first.result.current.result).toBe(result));
    first.unmount();
    // Seen recently: answered at once.
    expect(render().result.current.result).toBe(result);
    expect(runTile).toHaveBeenCalledOnce();
    forgetTileResults();
    const again = render();
    expect(again.result.current.loading).toBe(true);
    await waitFor(() => expect(again.result.current.result).toBe(result));
    expect(runTile).toHaveBeenCalledTimes(2);
  });
});
