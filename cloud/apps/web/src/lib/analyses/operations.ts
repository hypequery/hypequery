import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sized } from "@hypequery/embed/internal/dashboard-lib/edits";
import { lookForQuery } from "@hypequery/embed/internal/dashboard-lib/chart-look";
import { withoutEventTile } from "@hypequery/embed/internal/dashboard-lib/event-tile";
import { takesCompare } from "@hypequery/embed/internal/dashboard-lib/tile-query";
import { drawnValues } from "@hypequery/embed/internal/dashboard-lib/drawn-values";
import { assistantChartSchema, chartHintProblems } from "./chart-hint";
import {
  chartPatchSchema,
  displayPatchSchema,
  patchChart,
  patchDisplay,
  settingsOf,
  type ChartPatch,
} from "./chart-patch";
import { chooseChart } from "./chart-rules";
import {
  analysisDocumentSchema,
  dateRangeSchema,
  queryFilterSchema,
  sharedFilterSchema,
  tileLayoutSchema,
  OFFERED_GRAINS,
  tileQuerySchema,
  tileSchema,
  type AnalysisDocument,
  type AnalysisTile,
  MAX_PINNED_FILTERS,
} from "./document";

/**
 * Structured edits to an analysis (decision 0015 §7): what the assistant
 * sends instead of rewriting the document, so every change is small,
 * diffable and validated. Tile ids are minted here; charts follow the chart
 * rules, with the requested type kept only when it fits.
 */
/** How a tile sits on the dashboard, besides what it shows: the same on a new tile and an edit. */
const tileSettings = {
  hideTitle: tileSchema.shape.hideTitle,
  /** Beside its earlier period, as the tile editor's Compare sets it; null stops comparing. */
  compare: tileSchema.shape.compare.nullable(),
  /** On an edit, merged over the tile's own size, so `{ h: 2 }` keeps its width. */
  layout: tileLayoutSchema.optional(),
  /** Dashboard filters the tile doesn't take; an empty list takes them all again. */
  // Local (`region`) or one-hop (`project.name`), as dashboard filters are named.
  ignoreFilters: z
    .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}(\.[A-Za-z_][A-Za-z0-9_]{0,127})?$/))
    .max(10)
    .optional(),
  ignoreDateRange: z.boolean().optional(),
  /** No dashboard filter narrows the tile, now or as they change; false takes them again. */
  ignoreDashboardFilters: z.boolean().optional(),
};

export const newTileSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    dataset: z.string().min(1).max(128),
    query: tileQuerySchema,
    chart: assistantChartSchema.optional(),
    ...tileSettings,
  })
  .strict()
  // A chart draws what it claims (AN-V1): a comparison needs its calculation.
  .superRefine((tile, ctx) => {
    for (const message of tileChartProblems(tile.query, tile.chart))
      ctx.addIssue({ code: "custom", path: ["chart"], message });
    if (tile.query.by && !offeredGrain(tile.query.by))
      ctx.addIssue({ code: "custom", path: ["query", "by"], message: GRAIN_MESSAGE });
    if (holdsTwoStage(tile.query))
      ctx.addIssue({ code: "custom", path: ["query", "calculations"], message: TWO_STAGE_MESSAGE });
  });

/** New tiles group by the grains chat and the editor offer; stored minute and hour tiles keep theirs. */
const offeredGrain = (by: string) => (OFFERED_GRAINS as readonly string[]).includes(by);
const GRAIN_MESSAGE = `Group by ${OFFERED_GRAINS.join(", ")}.`;

/**
 * A per-group value or a total per group (Core's `nested`, `total`) is a
 * dataset measure (decision 0032), not a tile calculation: dashboards show
 * governed numbers. A chat answer may still use one.
 */
const holdsTwoStage = (query: { readonly calculations?: readonly object[] | undefined }) =>
  (query.calculations ?? []).some((entry) => "nested" in entry || "total" in entry);
const TWO_STAGE_MESSAGE =
  "A dashboard tile can't hold a per-group value or a total per group (nested, total): those will be measures in the data model. Answer it in chat instead, or use a measure the model has.";

/** What a tile's chart asks that its query can't back. A tile has a simpler way to compare. */
const tileChartProblems: typeof chartHintProblems = (query, chart) =>
  chartHintProblems(query, chart).map((message) =>
    message.startsWith("chart.compare")
      ? `${message} Or leave chart.compare out and set the tile's own compare, which needs no calculation.`
      : message,
  );

const tileId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const analysisOperationSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add_tile"),
      tile: newTileSchema,
      position: z.number().int().min(0).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("update_tile"),
      tileId,
      title: z.string().trim().min(1).max(120).optional(),
      /** Another dataset, with the query for it: the tile keeps its place and size. */
      dataset: z.string().min(1).max(128).optional(),
      query: tileQuerySchema.optional(),
      chart: chartPatchSchema.optional(),
      ...tileSettings,
    })
    .strict(),
  z.object({ op: z.literal("remove_tile"), tileId }).strict(),
  z.object({ op: z.literal("move_tile"), tileId, position: z.number().int().min(0) }).strict(),
  z.object({ op: z.literal("rename"), title: z.string().trim().min(1).max(120) }).strict(),
  z.object({ op: z.literal("set_filters"), filters: z.array(sharedFilterSchema).max(10) }).strict(),
  z.object({ op: z.literal("set_date_range"), dateRange: dateRangeSchema.nullable() }).strict(),
  /**
   * A chart's own filters: replaces them, leaving the rest of its query
   * as it is. They hold with the dashboard's filters (see `TileFilterPlan`).
   */
  z
    .object({
      op: z.literal("set_tile_filters"),
      tileId,
      filters: z.array(queryFilterSchema).max(20),
    })
    .strict(),
  /** Changes to every chart's display defaults on the dashboard; null clears them all. */
  z.object({ op: z.literal("set_display"), display: displayPatchSchema.nullable() }).strict(),
  z
    .object({
      op: z.literal("pin_filters"),
      filters: z.array(z.string()).max(MAX_PINNED_FILTERS),
    })
    .strict(),
]);

export type AnalysisOperation = z.infer<typeof analysisOperationSchema>;
export type NewTile = z.infer<typeof newTileSchema>;

/**
 * The tile's chart a change is merged over. A new query re-derives the values
 * drawn, unless the change names them, and keeps nothing said of a column it
 * no longer returns: the old ones were the old query's.
 */
function chartFor(
  tile: AnalysisTile,
  operation: {
    readonly query?: AnalysisTile["query"] | undefined;
    readonly chart?: ChartPatch | undefined;
  },
): AnalysisTile["chart"] {
  if (!operation.query) return tile.chart;
  const chart = lookForQuery(tile.chart, tile.query, operation.query);
  if (!operation.chart?.y) delete chart.y;
  return chart;
}

/**
 * A tile's chart drawing what the tile editor draws: each measure as its
 * calculations show it (a running total in its place, a comparison as its
 * earlier value beside it), unless the chart names its own values.
 */
function drawnLikeTheEditor(
  query: AnalysisTile["query"],
  chart: Parameters<typeof chooseChart>[1],
): Parameters<typeof chooseChart>[1] {
  if (chart?.y?.length || !query.calculations?.length) return chart;
  const columns = [
    ...(query.measures ?? []),
    ...query.calculations.flatMap((entry) => ("filter" in entry ? [entry.name] : [])),
  ];
  return { ...chart, y: drawnValues(columns, query.calculations) };
}

const mintTileId = () => `t_${randomBytes(6).toString("base64url")}`;

type TileSettings = Pick<NewTile, keyof typeof tileSettings>;

/** A tile with an edit's settings over its own; one that is off or empty isn't stored. */
function withSettings(tile: AnalysisTile, change: TileSettings): AnalysisTile {
  const next = { ...tile };
  for (const key of ["hideTitle", "ignoreDateRange", "ignoreDashboardFilters"] as const) {
    if (change[key]) next[key] = true;
    else if (change[key] === false) delete next[key];
  }
  if (change.ignoreFilters?.length) next.ignoreFilters = [...change.ignoreFilters];
  else if (change.ignoreFilters) delete next.ignoreFilters;
  if (change.compare) next.compare = change.compare;
  // A chart that no longer runs along time can't draw the comparison it had.
  else if (change.compare === null || !takesCompare(next)) delete next.compare;
  if (!change.layout) return next;
  // A new `h` sizes the tile again: a height dragged by hand would hold over it.
  const kept = { ...tile.layout };
  if (change.layout.h !== undefined) delete kept.height;
  // Sized as the dashboard's own resize sizes it: a default size stores nothing.
  return sized(next, { ...kept, ...change.layout });
}

/** Why a tile can't be compared as the edit asks, or null. */
const compareProblem = (tile: AnalysisTile, change: TileSettings) =>
  change.compare && !takesCompare(tile)
    ? `"${tile.title}" can't be compared with an earlier period: compare takes a chart along time (a query with \`by\`) or a number (chart type kpi) the dashboard's date range applies to.`
    : null;

function tileFrom(tile: NewTile): AnalysisTile {
  return withSettings(
    {
      id: mintTileId(),
      title: tile.title,
      dataset: tile.dataset,
      query: tile.query,
      chart: chooseChart(tile.query, drawnLikeTheEditor(tile.query, tile.chart)),
    },
    tile,
  );
}

/** What a new analysis starts with besides its tiles: a date range, and filters ready to pick. */
export type AnalysisSetup = {
  readonly dateRange?: AnalysisDocument["dateRange"];
  readonly pinnedFilters?: readonly string[];
};

/** A new analysis from a title and tiles. */
export function newAnalysis(title: string, tiles: readonly NewTile[], setup: AnalysisSetup = {}) {
  return analysisDocumentSchema.safeParse({
    version: 1,
    title,
    tiles: tiles.map(tileFrom),
    filters: [],
    ...(setup.dateRange ? { dateRange: setup.dateRange } : {}),
    ...(setup.pinnedFilters?.length ? { pinnedFilters: [...new Set(setup.pinnedFilters)] } : {}),
  });
}

/**
 * The document with a funnel or retention tile renamed, resized or its title
 * hidden; null where the edit asks for anything else, or there is no such tile.
 */
function withEventTileEdit(
  document: AnalysisDocument,
  edit: Extract<AnalysisOperation, { op: "update_tile" }>,
): AnalysisDocument | null {
  const { title, hideTitle, layout } = edit;
  const index = document.eventTiles?.findIndex((tile) => tile.id === edit.tileId) ?? -1;
  if (index === -1 || layout?.height !== undefined) return null;
  const takes = new Set(["op", "tileId", "title", "hideTitle", "layout"]);
  if (Object.entries(edit).some(([key, value]) => value !== undefined && !takes.has(key)))
    return null;
  const eventTiles = [...document.eventTiles!];
  const tile = { ...eventTiles[index]!, ...(title ? { title } : {}) };
  if (hideTitle) tile.hideTitle = true;
  else if (hideTitle === false) delete tile.hideTitle;
  if (layout) tile.layout = { ...tile.layout, ...layout };
  eventTiles[index] = tile;
  return { ...document, eventTiles };
}

/**
 * Applies edits in order. Fails on the first edit that names a tile that
 * isn't there, and on a result that isn't a valid document.
 */
export function applyAnalysisOperations(
  document: AnalysisDocument,
  operations: readonly AnalysisOperation[],
):
  | { readonly ok: true; readonly document: AnalysisDocument }
  | { readonly ok: false; readonly message: string } {
  let next: AnalysisDocument = {
    ...document,
    tiles: [...document.tiles],
    filters: [...document.filters],
  };
  for (const [index, operation] of operations.entries()) {
    const at = (id: string) => next.tiles.findIndex((tile) => tile.id === id);
    const missing = (id: string) => ({
      ok: false as const,
      // Funnel and retention tiles are listed too, but these edits don't reach them.
      message: next.eventTiles?.some((tile) => tile.id === id)
        ? `Edit ${index + 1}: "${id}" is a funnel or retention tile. Chat can rename, resize or remove it, or hide its title (update_tile with only title, hideTitle or layout; remove_tile); the user changes the rest on the dashboard. These tiles always come after the charts.`
        : `Edit ${index + 1}: no tile "${id}" in this analysis.`,
    });
    switch (operation.op) {
      case "add_tile": {
        if (holdsTwoStage(operation.tile.query))
          return { ok: false, message: `Edit ${index + 1}: ${TWO_STAGE_MESSAGE}` };
        const added = tileFrom(operation.tile);
        const problem = compareProblem(added, operation.tile);
        if (problem) return { ok: false, message: `Edit ${index + 1}: ${problem}` };
        const tiles = [...next.tiles];
        tiles.splice(operation.position ?? tiles.length, 0, added);
        next = { ...next, tiles };
        break;
      }
      case "update_tile": {
        const position = at(operation.tileId);
        if (position === -1) {
          const events = withEventTileEdit(next, operation);
          if (!events) return missing(operation.tileId);
          next = events;
          break;
        }
        const current = next.tiles[position]!;
        if (operation.dataset && operation.dataset !== current.dataset && !operation.query)
          return {
            ok: false,
            message: `Edit ${index + 1}: changing a tile's dataset needs the query for the new one.`,
          };
        const query = operation.query ?? current.query;
        if (query.by && query.by !== current.query.by && !offeredGrain(query.by))
          return { ok: false, message: `Edit ${index + 1}: ${GRAIN_MESSAGE}` };
        if (operation.query && holdsTwoStage(query))
          return { ok: false, message: `Edit ${index + 1}: ${TWO_STAGE_MESSAGE}` };
        const problem = tileChartProblems(query, operation.chart && settingsOf(operation.chart))[0];
        if (problem) return { ok: false, message: `Edit ${index + 1}: ${problem}` };
        const rest: AnalysisTile = {
          ...current,
          ...(operation.title ? { title: operation.title } : {}),
          ...(operation.dataset ? { dataset: operation.dataset } : {}),
          query,
          // A changed query or chart gets the chart its shape calls for, with
          // the requested settings over the tile's own: its type, encoding and
          // look (one option changed keeps the rest).
          chart:
            operation.query || operation.chart
              ? chooseChart(
                  query,
                  drawnLikeTheEditor(
                    query,
                    patchChart(chartFor(current, operation), operation.chart ?? {}, query),
                  ),
                )
              : current.chart,
        };
        const updated = withSettings(rest, operation);
        const uncompared = compareProblem(updated, operation);
        if (uncompared) return { ok: false, message: `Edit ${index + 1}: ${uncompared}` };
        const tiles = [...next.tiles];
        tiles[position] = updated;
        next = { ...next, tiles };
        break;
      }
      case "remove_tile": {
        if (next.eventTiles?.some((tile) => tile.id === operation.tileId)) {
          next = withoutEventTile(next, operation.tileId);
          break;
        }
        if (at(operation.tileId) === -1) return missing(operation.tileId);
        next = { ...next, tiles: next.tiles.filter((tile) => tile.id !== operation.tileId) };
        break;
      }
      case "move_tile": {
        const position = at(operation.tileId);
        if (position === -1) return missing(operation.tileId);
        const tiles = [...next.tiles];
        const [moved] = tiles.splice(position, 1);
        tiles.splice(Math.min(operation.position, tiles.length), 0, moved!);
        next = { ...next, tiles };
        break;
      }
      case "rename":
        next = { ...next, title: operation.title };
        break;
      case "set_filters":
        next = { ...next, filters: operation.filters };
        break;
      case "set_date_range": {
        const copy: AnalysisDocument = { ...next };
        delete copy.dateRange;
        next = operation.dateRange === null ? copy : { ...copy, dateRange: operation.dateRange };
        break;
      }
      case "set_tile_filters": {
        const position = at(operation.tileId);
        if (position === -1) return missing(operation.tileId);
        const current = next.tiles[position]!;
        const query = { ...current.query };
        delete query.filters;
        const tiles = [...next.tiles];
        tiles[position] = {
          ...current,
          query: operation.filters.length ? { ...query, filters: [...operation.filters] } : query,
        };
        next = { ...next, tiles };
        break;
      }
      case "set_display": {
        const copy: AnalysisDocument = { ...next };
        delete copy.display;
        // An empty display clears them, as the dashboard's own edit does.
        const display =
          operation.display && Object.keys(operation.display).length
            ? patchDisplay(next.display, operation.display)
            : {};
        next = Object.keys(display).length ? { ...copy, display } : copy;
        break;
      }
      case "pin_filters": {
        const copy: AnalysisDocument = { ...next };
        delete copy.pinnedFilters;
        next = operation.filters.length
          ? { ...copy, pinnedFilters: [...new Set(operation.filters)] }
          : copy;
        break;
      }
    }
  }
  const parsed = analysisDocumentSchema.safeParse(next);
  return parsed.success
    ? { ok: true, document: parsed.data }
    : {
        ok: false,
        message: `The edited analysis is invalid: ${parsed.error.issues[0]?.message ?? "unknown problem"}.`,
      };
}
