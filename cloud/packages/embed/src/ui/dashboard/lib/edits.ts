import { chooseChart, mergeChart } from "./chart-rules";
import type {
  AnalysisDocument,
  AnalysisTile,
  ChartDisplay,
  ChartSpec,
  QueryFilter,
  TileLayout,
} from "./document";
import { copySuffixTitle as copyTitle } from "./copy-title";
import { withTile } from "./record";

/** A tile as the tile editor builds it; the edit gives it its id. */
export type DashboardTileContent = Omit<AnalysisTile, "id">;

/**
 * Direct edits on the dashboard page, in the shapes of the analysis
 * operations (`lib/analyses/operations.ts`) the assistant sends. Those mint
 * tile ids with `node:crypto`, so the browser applies them here, minting a
 * tile id unique in the document; the server validates every save against
 * the document schema.
 */
export type DashboardEdit =
  | { readonly op: "rename"; readonly title: string }
  /** Takes a filter off the bar (its pin), for everyone who opens the dashboard. */
  | { readonly op: "unpin_filter"; readonly filter: string }
  | { readonly op: "rename_tile"; readonly tileId: string; readonly title: string }
  | { readonly op: "move_tile"; readonly tileId: string; readonly position: number }
  | { readonly op: "remove_tile"; readonly tileId: string }
  | { readonly op: "add_tile"; readonly tile: DashboardTileContent }
  | { readonly op: "update_tile"; readonly tileId: string; readonly tile: DashboardTileContent }
  /** A tile's size; null (or nothing set) sizes it by its chart type again. */
  | { readonly op: "set_tile_layout"; readonly tileId: string; readonly layout: TileLayout | null }
  /** Changes to a tile's chart: display and table options merge over its own. */
  | {
      readonly op: "update_tile_chart";
      readonly tileId: string;
      readonly chart: Partial<ChartSpec>;
    }
  /** A tile's own filters, which hold together with the dashboard's. */
  | {
      readonly op: "set_tile_filters";
      readonly tileId: string;
      readonly filters: readonly QueryFilter[];
    }
  /** Which dashboard filters a tile doesn't take. */
  | {
      readonly op: "set_tile_scope";
      readonly tileId: string;
      readonly ignoreFilters: readonly string[];
      readonly ignoreDateRange: boolean;
      /** No dashboard filter narrows it, now or as they change. */
      readonly ignoreDashboardFilters?: boolean;
    }
  | { readonly op: "duplicate_tile"; readonly tileId: string }
  /** Every chart's display defaults; null clears them. */
  | { readonly op: "set_display"; readonly display: ChartDisplay | null };

/**
 * A layout with only what differs from the default: a normal height isn't
 * stored. The assistant's `update_tile` sizes tiles the same way.
 */
export function sized(tile: AnalysisTile, layout: TileLayout | null): AnalysisTile {
  const rest: AnalysisTile = { ...tile };
  delete rest.layout;
  const next: TileLayout = {
    ...(layout?.w !== undefined ? { w: layout.w } : {}),
    ...(layout?.h === 2 && layout.height === undefined ? { h: 2 } : {}),
    ...(layout?.height !== undefined ? { height: layout.height } : {}),
  };
  return Object.keys(next).length ? { ...rest, layout: next } : rest;
}

const withTileChange = (
  document: AnalysisDocument,
  tileId: string,
  change: (tile: AnalysisTile) => AnalysisTile,
): AnalysisDocument => ({
  ...document,
  tiles: document.tiles.map((tile) => (tile.id === tileId ? change(tile) : tile)),
});

export function applyDashboardEdit(
  document: AnalysisDocument,
  edit: DashboardEdit,
): AnalysisDocument {
  switch (edit.op) {
    case "rename":
      return { ...document, title: edit.title.trim() || document.title };
    case "unpin_filter": {
      const pinned = (document.pinnedFilters ?? []).filter((name) => name !== edit.filter);
      const next: AnalysisDocument = { ...document, pinnedFilters: pinned };
      if (!pinned.length) delete (next as { pinnedFilters?: readonly string[] }).pinnedFilters;
      return next;
    }
    case "rename_tile":
      return {
        ...document,
        tiles: document.tiles.map((tile) =>
          tile.id === edit.tileId ? { ...tile, title: edit.title.trim() || tile.title } : tile,
        ),
      };
    case "move_tile": {
      const from = document.tiles.findIndex((tile) => tile.id === edit.tileId);
      if (from === -1) return document;
      const tiles = [...document.tiles];
      const [moved] = tiles.splice(from, 1);
      tiles.splice(Math.max(0, Math.min(edit.position, tiles.length)), 0, moved!);
      return { ...document, tiles };
    }
    case "remove_tile":
      return { ...document, tiles: document.tiles.filter((tile) => tile.id !== edit.tileId) };
    case "add_tile":
      return withTile(document, edit.tile);
    case "update_tile":
      // The tile keeps its id, place and size; everything else is the editor's.
      return {
        ...document,
        tiles: document.tiles.map((tile) =>
          tile.id === edit.tileId
            ? {
                ...edit.tile,
                id: tile.id,
                ...(tile.layout ? { layout: tile.layout } : {}),
              }
            : tile,
        ),
      };
    case "update_tile_chart":
      return withTileChange(document, edit.tileId, (tile) => ({
        ...tile,
        chart: chooseChart(tile.query, mergeChart(tile.chart, edit.chart)),
      }));
    case "set_tile_filters":
      return withTileChange(document, edit.tileId, (tile) => {
        const query = { ...tile.query };
        delete query.filters;
        return {
          ...tile,
          query: edit.filters.length ? { ...query, filters: [...edit.filters] } : query,
        };
      });
    case "set_tile_scope":
      return withTileChange(document, edit.tileId, (tile) => {
        const rest: AnalysisTile = { ...tile };
        delete rest.ignoreFilters;
        delete rest.ignoreDateRange;
        delete rest.ignoreDashboardFilters;
        return {
          ...rest,
          ...(edit.ignoreFilters.length ? { ignoreFilters: [...edit.ignoreFilters] } : {}),
          ...(edit.ignoreDateRange ? { ignoreDateRange: true } : {}),
          ...(edit.ignoreDashboardFilters ? { ignoreDashboardFilters: true } : {}),
        };
      });
    case "duplicate_tile": {
      const at = document.tiles.findIndex((tile) => tile.id === edit.tileId);
      if (at === -1) return document;
      const source = document.tiles[at]!;
      const copied = withTile(document, { ...source, title: copyTitle(source.title) });
      const copy = copied.tiles.at(-1)!;
      const tiles = [...document.tiles];
      tiles.splice(at + 1, 0, copy);
      return { ...document, tiles };
    }
    case "set_display": {
      const rest: AnalysisDocument = { ...document };
      delete rest.display;
      return edit.display && Object.keys(edit.display).length
        ? { ...rest, display: edit.display }
        : rest;
    }
    case "set_tile_layout":
      return {
        ...document,
        tiles: document.tiles.map((tile) =>
          tile.id === edit.tileId ? sized(tile, edit.layout) : tile,
        ),
      };
  }
}

/**
 * An answer as a new tile, drawn as the person last saw it. Answers carry the
 * chart core's read-only query and chart; the server validates the tile again.
 */
export function tileFromAnswer(answer: {
  readonly title: string;
  readonly dataset: string;
  readonly query: object;
  readonly chart: object;
}): DashboardTileContent {
  return {
    title: answer.title,
    dataset: answer.dataset,
    query: answer.query as AnalysisTile["query"],
    chart: answer.chart as AnalysisTile["chart"],
  };
}
