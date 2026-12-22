import { randomBytes } from "node:crypto";
import { z } from "zod";
import { sized } from "@hypequery/embed/internal/dashboard-lib/edits";
import { drawnValues } from "@hypequery/embed/internal/dashboard-lib/drawn-values";
import { assistantChartSchema, chartHintProblems } from "./chart-hint";
import { chooseChart, mergeChart } from "./chart-rules";
import {
  analysisDocumentSchema,
  dateRangeSchema,
  displaySchema,
  queryFilterSchema,
  sharedFilterSchema,
  tileLayoutSchema,
  OFFERED_GRAINS,
  tileQuerySchema,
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
export const newTileSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    dataset: z.string().min(1).max(128),
    query: tileQuerySchema,
    chart: assistantChartSchema.optional(),
  })
  .strict()
  // A chart draws what it claims (AN-V1): a comparison needs its calculation.
  .superRefine((tile, ctx) => {
    for (const message of chartHintProblems(tile.query, tile.chart))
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
      query: tileQuerySchema.optional(),
      chart: assistantChartSchema.optional(),
      /** Merged over the tile's own size, so `{ h: 2 }` keeps its width. */
      layout: tileLayoutSchema.optional(),
      /** Dashboard filters this tile doesn't take; an empty list takes them all again. */
      // Local (`region`) or one-hop (`project.name`), as dashboard filters are named.
      ignoreFilters: z
        .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}(\.[A-Za-z_][A-Za-z0-9_]{0,127})?$/))
        .max(10)
        .optional(),
      ignoreDateRange: z.boolean().optional(),
      /** No dashboard filter narrows this tile, now or as they change; false takes them again. */
      ignoreDashboardFilters: z.boolean().optional(),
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
  /** Every chart's display defaults on the dashboard; null clears them. */
  z.object({ op: z.literal("set_display"), display: displaySchema.nullable() }).strict(),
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
 * drawn, unless the change names them: the old `y` was the old query's.
 */
function chartFor(
  chart: AnalysisTile["chart"],
  operation: { readonly query?: unknown; readonly chart?: { readonly y?: unknown } | undefined },
): AnalysisTile["chart"] {
  if (!operation.query || operation.chart?.y) return chart;
  const rest = { ...chart };
  delete rest.y;
  return rest;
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

function tileFrom(tile: NewTile) {
  return {
    id: mintTileId(),
    title: tile.title,
    dataset: tile.dataset,
    query: tile.query,
    chart: chooseChart(tile.query, drawnLikeTheEditor(tile.query, tile.chart)),
  };
}

/** A new analysis from a title and tiles. */
/** What a new analysis starts with besides its tiles: a date range, and filters ready to pick. */
export type AnalysisSetup = {
  readonly dateRange?: AnalysisDocument["dateRange"];
  readonly pinnedFilters?: readonly string[];
};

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
        ? `Edit ${index + 1}: "${id}" is a funnel or retention tile, which can't be changed from chat. The user can change or remove it on the dashboard.`
        : `Edit ${index + 1}: no tile "${id}" in this analysis.`,
    });
    switch (operation.op) {
      case "add_tile": {
        if (holdsTwoStage(operation.tile.query))
          return { ok: false, message: `Edit ${index + 1}: ${TWO_STAGE_MESSAGE}` };
        const tiles = [...next.tiles];
        tiles.splice(operation.position ?? tiles.length, 0, tileFrom(operation.tile));
        next = { ...next, tiles };
        break;
      }
      case "update_tile": {
        const position = at(operation.tileId);
        if (position === -1) return missing(operation.tileId);
        const current = next.tiles[position]!;
        const query = operation.query ?? current.query;
        if (query.by && query.by !== current.query.by && !offeredGrain(query.by))
          return { ok: false, message: `Edit ${index + 1}: ${GRAIN_MESSAGE}` };
        if (operation.query && holdsTwoStage(query))
          return { ok: false, message: `Edit ${index + 1}: ${TWO_STAGE_MESSAGE}` };
        const problem = chartHintProblems(query, operation.chart)[0];
        if (problem) return { ok: false, message: `Edit ${index + 1}: ${problem}` };
        const tiles = [...next.tiles];
        // A new `h` sizes the tile again: a height dragged by hand would hold over it.
        const kept = { ...current.layout };
        if (operation.layout?.h !== undefined) delete kept.height;
        const layout = operation.layout ? { ...kept, ...operation.layout } : undefined;
        const scope = {
          ...(operation.ignoreFilters !== undefined
            ? operation.ignoreFilters.length
              ? { ignoreFilters: [...operation.ignoreFilters] }
              : {}
            : current.ignoreFilters
              ? { ignoreFilters: current.ignoreFilters }
              : {}),
          ...((operation.ignoreDateRange ?? current.ignoreDateRange)
            ? { ignoreDateRange: true }
            : {}),
          ...((operation.ignoreDashboardFilters ?? current.ignoreDashboardFilters)
            ? { ignoreDashboardFilters: true }
            : {}),
        };
        const rest: AnalysisTile = { ...current };
        delete rest.ignoreFilters;
        delete rest.ignoreDateRange;
        delete rest.ignoreDashboardFilters;
        const updated: AnalysisTile = {
          ...rest,
          ...scope,
          ...(operation.title ? { title: operation.title } : {}),
          query,
          // A changed query or chart gets the chart its shape calls for, with
          // the requested settings over the tile's own: its type, encoding and
          // look (display and table options merge, so one change keeps the rest).
          chart:
            operation.query || operation.chart
              ? chooseChart(
                  query,
                  drawnLikeTheEditor(
                    query,
                    mergeChart(chartFor(current.chart, operation), operation.chart ?? {}),
                  ),
                )
              : current.chart,
        };
        // Sized as the dashboard's own resize sizes it: a default size stores nothing.
        tiles[position] = layout ? sized(updated, layout) : updated;
        next = { ...next, tiles };
        break;
      }
      case "remove_tile": {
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
        next =
          operation.display && Object.keys(operation.display).length
            ? { ...copy, display: operation.display }
            : copy;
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
