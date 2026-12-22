import { z } from "zod";
import type { AnalysisTile, ChartDisplay, ChartSpec } from "@/lib/analyses/document";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  exportFilename,
  exportStream,
  MAX_EXPORT_ROWS,
  type ExportColumn,
  type ExportFormat,
} from "./export-stream";
import type { DashboardDatasetFields } from "./field-catalog";
import { runTileWithin, tilePreviewSchema, tileRunSchema } from "./tile-endpoint";
import {
  comparisonRefused,
  memberTileScope,
  plannedTile,
  tileView,
  uncompared,
  withComparisonFallback,
} from "./tile-plan";
import { comparesTotal, type DashboardDatasetFilters, type DashboardFilters } from "./tile-query";
import type { TileRunQuery } from "./tile-runner";
import {
  applyQueryTransforms,
  firstRowsNote,
  MAX_TRANSFORM_ROWS,
  transformedFromFirstRows,
  transformExecutionQuery,
  transformResultFields,
} from "@hypequery/embed/internal/dashboard-lib/transforms";

/**
 * Downloads on the server: a tile's whole result, not what it draws,
 * paged from the gateway 10,000 rows at a time and streamed as CSV or XLSX,
 * up to 1M rows. Every page runs as the member, so it is logged and metered
 * like any query. The browser never builds the file.
 */

const format = z.enum(["csv", "xlsx"]);
export const tileExportSchema = tileRunSchema.pick({ view: true }).extend({ format }).strict();
export const tileExportPreviewSchema = tilePreviewSchema
  .pick({ view: true, tile: true, display: true })
  .extend({ format })
  .strict();

const noStore = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) =>
  Response.json({ error }, { status, headers: noStore });

/** The columns a download holds, in the result's order, named as the chart names them. */
export function exportColumns(query: AnalysisTile["query"], chart: ChartSpec): ExportColumn[] {
  const fields = transformResultFields(query);
  const first = query.measures?.[0];
  return fields.map((field) => {
    // The chart's own `format` is its first measure's.
    const format = chart.formats?.[field] ?? (field === first ? chart.format : undefined);
    return {
      field,
      label: chart.labels?.[field] ?? field,
      ...(format ? { format } : {}),
    };
  });
}

/**
 * Streams one tile's whole result as a file. The first page runs before the
 * response starts, so a refusal is a proper error rather than a broken file.
 */
export async function exportTile(input: {
  readonly tile: AnalysisTile;
  readonly display: ChartDisplay | undefined;
  readonly view: z.infer<typeof tileRunSchema>["view"];
  readonly format: ExportFormat;
  readonly role: string;
  readonly active: ActiveDeploymentContract | undefined;
  readonly run: TileRunQuery;
  readonly signal?: AbortSignal;
  readonly now?: Date;
}): Promise<Response> {
  const { tile } = input;
  const scope = memberTileScope(tile, input.role, input.active);
  if (!scope.ok) return fail(scope.error, scope.status);
  const catalog = scope.filters.find((entry) => entry.dataset === tile.dataset);
  if (tile.compare && comparesTotal(tile) && !tile.query.dimensions?.length)
    return exportComparedTotal(input, scope, catalog);
  // As the tile's own run does (`runTileWithin`): a comparison Core refuses
  // for this tile (a measure it can't shift), and the download has it as saved.
  const view = tileView(input.view);
  const { outcome } = await withComparisonFallback(
    tile,
    (asked) => streamTile({ ...input, tile: asked }, view, catalog, scope.fields),
    (outcome) => !(outcome instanceof Response) && comparisonRefused(outcome.category),
  );
  return outcome instanceof Response ? outcome : fail(outcome.message, outcome.status);
}

/**
 * A compared number's download: the row the tile shows, each measure beside its
 * value for the range before. When there was nothing to compare, the workbook
 * says why, as the tile does.
 */
async function exportComparedTotal(
  input: Parameters<typeof exportTile>[0],
  scope: Extract<ReturnType<typeof memberTileScope>, { ok: true }>,
  catalog: DashboardDatasetFilters | undefined,
): Promise<Response> {
  const now = input.now ?? new Date();
  const outcome = await runTileWithin({
    tile: input.tile,
    display: input.display,
    body: { view: input.view },
    deployment: scope.deployment,
    filters: scope.filters,
    fields: scope.fields,
    run: input.run,
    now,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!outcome.ok) return fail(outcome.error, outcome.status);
  const { rows, notes, chart: compared } = outcome.result;
  const tile = uncompared(input.tile);
  const { chart } = plannedTile({
    tile,
    view: tileView(input.view),
    catalog,
    fields: scope.fields,
    display: input.display,
    now,
  });
  const columns = exportColumns(tile.query, chart);
  const earlier = Object.entries(compared?.previous ?? {}).flatMap(([field, { of, period }]) => {
    const measure = columns.find((column) => column.field === of);
    return measure ? [{ ...measure, field, label: `${measure.label} (${period})` }] : [];
  });
  const file = await fileResponse(input, {
    columns: [...columns, ...earlier],
    ...(notes.length ? { note: notes.join(" ") } : {}),
    maxRows: rows.length,
    fetchPage: async (offset, limit) => ({ rows: rows.slice(offset, offset + limit) }),
  });
  return file instanceof Response ? file : fail(file.message, file.status);
}

type Refusal = {
  readonly message: string;
  readonly status: number;
  readonly category?: Extract<Awaited<ReturnType<TileRunQuery>>, { ok: false }>["category"];
};

const refusal = (message: string, status: number, category?: Refusal["category"]): Refusal => ({
  message,
  status: status >= 400 ? status : 502,
  ...(category ? { category } : {}),
});

/** The download through one view, or why its first page was refused. */
async function streamTile(
  input: Parameters<typeof exportTile>[0],
  view: DashboardFilters,
  catalog: DashboardDatasetFilters | undefined,
  fields: readonly DashboardDatasetFields[],
): Promise<Response | Refusal> {
  const { tile } = input;
  // Compared (AN-V2), the download has the columns the tile draws, named as it names them.
  const { plan, chart } = plannedTile({
    tile,
    view,
    catalog,
    fields,
    display: input.display,
    now: input.now ?? new Date(),
  });
  const { query } = plan;
  const columns = exportColumns(query, chart);
  let transformedRows: readonly Record<string, unknown>[] | null = null;
  /** What the workbook says when calculations covered only the first rows, as the tile does. */
  let note: string | null = null;
  if (query.transforms?.length) {
    const outcome = await input.run(tile.dataset, transformExecutionQuery(query));
    if (!outcome.ok) return refusal(outcome.message, outcome.status, outcome.category);
    transformedRows = applyQueryTransforms(outcome.rows, query.transforms);
    const firstRows = transformedFromFirstRows(query, outcome.rows.length, outcome.page);
    if (firstRows !== null) note = firstRowsNote(firstRows);
    // Only the system's cap is news: a tile's own limit is what was asked for.
    else if (outcome.page?.hasMore && (query.limit ?? Infinity) > MAX_TRANSFORM_ROWS)
      note = `The first ${outcome.rows.length.toLocaleString("en")} rows; more matched.`;
  }
  // Pages need a total order: the tile's own, then every column it groups by.
  const grouped = columns.filter((column) => !(query.measures ?? []).includes(column.field));
  const own = query.orderBy ?? [];
  const orderBy = [
    ...own,
    // Ties break by the grouped columns, so no page repeats or skips a row.
    ...grouped
      .filter((column) => !own.some((order) => order.field === column.field))
      .map((column) => ({ field: column.field, direction: "asc" as const })),
  ];
  const { limit: cut, ...rest } = query;
  return fileResponse(input, {
    columns,
    ...(note ? { note } : {}),
    maxRows: transformedRows?.length ?? Math.min(cut ?? MAX_EXPORT_ROWS, MAX_EXPORT_ROWS),
    fetchPage: async (offset, limit) => {
      if (transformedRows)
        return {
          rows: transformedRows.slice(offset, Math.min(offset + limit, transformedRows.length)),
        };
      // The tile's own limit (its Top 10) is the whole result, never "the first rows of more".
      const asked = cut === undefined ? limit : Math.min(limit, cut - offset);
      if (asked <= 0) return { rows: [] };
      const outcome = await input.run(tile.dataset, {
        ...rest,
        ...(orderBy.length ? { orderBy } : {}),
        limit: asked,
        ...(offset ? { offset } : {}),
      });
      if (!outcome.ok)
        throw Object.assign(new Error(outcome.message), {
          status: outcome.status,
          category: outcome.category,
        });
      return { rows: outcome.rows };
    },
  });
}

/** The file as a response, its first page already read, or why that page was refused. */
async function fileResponse(
  input: Parameters<typeof exportTile>[0],
  file: Pick<Parameters<typeof exportStream>[0], "columns" | "note" | "maxRows" | "fetchPage">,
): Promise<Response | Refusal> {
  const download = exportStream({
    ...file,
    format: input.format,
    sheetName: input.tile.title,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const reader = download.stream.getReader();
  let first: ReadableStreamReadResult<Uint8Array>;
  try {
    first = await reader.read();
  } catch (error) {
    const { status, category } = error as { status?: number; category?: Refusal["category"] };
    return refusal(
      error instanceof Error ? error.message : "The download failed.",
      status ?? 502,
      category,
    );
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (first.done) controller.close();
      else controller.enqueue(first.value);
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  const filename = exportFilename(input.tile.title, input.format);
  return new Response(body, {
    headers: {
      ...noStore,
      "Content-Type": download.contentType,
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
