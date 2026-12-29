import type { AnalysisDocument, AnalysisTile } from "./document";

/**
 * A dashboard (the app) or analysis (embed) as the shared renderer shows it:
 * the stored document, who may change it and what the published model can no
 * longer run. Each host's data source returns its own records in this shape.
 */

/** Someone who made or changed a dashboard; null when they've left. */
export type DashboardPerson = { readonly id: string; readonly name: string } | null;

/** A tile the published model can no longer run, naming what it lacks. */
export type BrokenTile = {
  readonly tileId: string;
  /** The dataset is gone, unpublished, or outside the viewer's permission set. */
  readonly reason: "dataset-unavailable" | "fields-missing";
  /** The fields the tile uses that the published contract no longer has (or the viewer can't see). */
  readonly missing: readonly string[];
  /** The app: limited to groups the viewer isn't in, so the tile comes as a placeholder. */
  readonly noAccess?: true;
};

export type DashboardRecord = {
  readonly id: string;
  readonly title: string;
  readonly document: AnalysisDocument;
  readonly revision: number;
  /** The viewer owns it, and so may change it. */
  readonly mine: boolean;
  /** Shared, read-only, with the project (the app) or the end user's tenant (embed). */
  readonly shared: boolean;
  readonly sharedAt: string | null;
  /** Its owner, for "Shared by …"; absent where the host doesn't say who. */
  readonly createdBy?: DashboardPerson;
  readonly brokenTiles?: readonly BrokenTile[];
  /** Shared filters no tile's dataset declares any more. */
  readonly brokenFilters?: readonly string[];
};

/** One saved version, newest first in a list. */
export type DashboardVersion = {
  readonly revision: number;
  readonly author: "user" | "assistant";
  readonly createdAt: string;
};

export type DashboardResult<T, Current = DashboardRecord> =
  | { readonly ok: true; readonly value: T }
  /** `current` is set when the save was refused as stale (409). */
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
      readonly current?: Current;
    };

/** A new, empty dashboard. */
export function blankDashboard(title = "Untitled dashboard"): AnalysisDocument {
  return { version: 1, title, tiles: [], filters: [] };
}

/** A tile id unique within the document. */
export function newTileId(document: Pick<AnalysisDocument, "tiles">) {
  const taken = new Set(document.tiles.map((tile) => tile.id));
  for (let index = document.tiles.length + 1; ; index += 1) {
    const id = `tile-${index}`;
    if (!taken.has(id)) return id;
  }
}

/** Appends a tile, giving it a fresh id. */
export function withTile(
  document: AnalysisDocument,
  tile: Omit<AnalysisTile, "id">,
): AnalysisDocument {
  return { ...document, tiles: [...document.tiles, { ...tile, id: newTileId(document) }] };
}
