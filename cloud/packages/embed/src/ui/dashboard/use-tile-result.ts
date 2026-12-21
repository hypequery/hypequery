"use client";

import { useState } from "react";
import {
  createQueryQueue,
  createRecentCache,
  defaultPageSize,
  useQueuedQuery,
  type QueryQueue,
  type RecentCache,
  type ServerPaging,
} from "../index";
import { retryWhenBusy } from "../retry-when-busy";
import type { AnalysisTile } from "./lib/document";
import type { TileResult } from "./lib/tile-result";
import { useOptionalDashboardSource, type DashboardSource, type TileRun } from "./source";

export type { TileRun } from "./source";

type Sort = NonNullable<ServerPaging["sort"]>;

/**
 * Tiles one page runs at once, per source (four); the rest stay loading until
 * a slot frees, and a tile the gateway refused as busy asks again
 * (`retryWhenBusy`). Apart from answer cards' queues, so a dashboard never
 * holds up a chat. Results seen recently are kept, so paging back, or a tile
 * remounting, shows at once.
 */
const perSource = new WeakMap<
  DashboardSource["runTile"],
  {
    readonly queue: QueryQueue;
    readonly cache: RecentCache<TileResult>;
    /** The `forgetTileResults` call its cache dates from. */
    readonly generation: number;
  }
>();
// Counted rather than holding every cache, so a source's cache goes with it.
let generation = 0;
function sourceQueue(runTile: DashboardSource["runTile"]) {
  let found = perSource.get(runTile);
  if (!found || found.generation !== generation) {
    found = {
      queue: found?.queue ?? createQueryQueue(4),
      cache: createRecentCache<TileResult>({ ttlMs: 30_000, max: 100 }),
      generation,
    };
    perSource.set(runTile, found);
  }
  return found;
}
/** Forgets every recent result, e.g. between tests. */
export function forgetTileResults() {
  generation += 1;
}

/**
 * What of a tile changes its numbers: its dataset, query, chart shape and
 * opt-outs. `chart.y` too: a transformed pivot's measures are the chart's.
 */
export function tileRunKey(tile: AnalysisTile) {
  const { chart } = tile;
  return [
    tile.dataset,
    tile.query,
    chart.type,
    chart.y ?? null,
    chart.x ?? null,
    chart.series ?? null,
    chart.display?.topN ?? null,
    chart.display?.order ?? null,
    chart.table?.pageSize ?? null,
    chart.table?.sort ?? null,
    chart.table?.totals ?? null,
    tile.ignoreFilters ?? null,
    tile.ignoreDateRange ?? null,
    tile.ignoreDashboardFilters ?? null,
    tile.compare ?? null,
  ];
}

/**
 * A tile's result from the server, once `enabled` (near the viewport, and
 * not while an edit saves). A table or pivot pages and sorts here: the page
 * and sort go to the server, which returns that page alone.
 */
export function useTileResult({
  run,
  tile,
  enabled,
  refreshedAt,
  runTile: given,
}: {
  run: TileRun;
  tile: AnalysisTile;
  enabled: boolean;
  /** Runs the tile; by default the dashboard's own. An answer card in chat passes its source's. */
  runTile?: DashboardSource["runTile"];
  /** When the viewer last asked for fresh numbers: results from before it are rerun. */
  refreshedAt?: number;
}) {
  const fromDashboard = useOptionalDashboardSource();
  const runTile = given ?? fromDashboard?.runTile;
  if (!runTile) throw new Error("Tiles need a runTile: inside a dashboard, or passed in.");
  const { queue, cache } = sourceQueue(runTile);
  const base = JSON.stringify([
    run.kind,
    run.kind === "saved"
      ? [run.dashboardId, tile.id, run.view]
      : [run.display ?? null, run.view ?? null],
    tileRunKey(tile),
  ]);
  // A viewer's page and sort belong to the tile as it is: a new filter starts again at the top.
  const [paging, setPaging] = useState<{
    readonly base: string;
    readonly offset: number;
    readonly sort?: Sort | undefined;
  }>({ base, offset: 0 });
  const current = paging.base === base ? paging : { base, offset: 0 };
  const size = tile.chart.table?.pageSize ?? defaultPageSize(tile.chart.type);
  const key = JSON.stringify([base, current.offset, current.sort ?? null, refreshedAt ?? 0]);
  const table = tile.chart.type === "table" || tile.chart.type === "pivot";
  const { value, error, loading, retry } = useQueuedQuery({
    key,
    queue,
    cache,
    enabled,
    // A tile refused only because the gateway was busy (its own neighbours
    // queued ahead) waits and asks again, still loading, keeping its place.
    run: (signal) =>
      retryWhenBusy(
        () =>
          runTile(
            run,
            tile,
            {
              ...(table ? { page: { offset: current.offset, limit: size } } : {}),
              ...(current.sort ? { sort: current.sort } : {}),
              ...(refreshedAt ? { refreshedAt } : {}),
            },
            signal,
          ),
        signal,
      ),
  });

  return {
    result: value,
    error:
      loading || value ? null : error instanceof Error ? error.message : "The query could not run.",
    /** The failed request's id, when the host says. */
    requestId:
      !loading && !value && typeof (error as { requestId?: unknown } | null)?.requestId === "string"
        ? (error as { requestId: string }).requestId
        : undefined,
    loading,
    retry,
    offset: current.offset,
    size,
    sort: current.sort,
    setOffset: (offset: number) => setPaging({ base, offset, sort: current.sort }),
    setSort: (sort: Sort | undefined) => setPaging({ base, offset: 0, sort }),
  };
}
