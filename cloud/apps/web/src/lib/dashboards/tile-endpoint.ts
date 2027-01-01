import { MAX_TABLE_ROWS } from "@hypequery/embed/internal/charts";
import { z } from "zod";
import {
  DASHBOARD_COMPARES,
  dateRangeSchema,
  displaySchema,
  sharedFilterSchema,
  tileSchema,
  type AnalysisTile,
  type ChartDisplay,
} from "@/lib/analyses/document";
import { datasetShape } from "@/lib/analyses/run-query";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { DashboardDatasetFields } from "./field-catalog";
import {
  comparesTotal,
  notComparedReason,
  previousRange,
  resolveDateRange,
  tileQuery,
  type DashboardDatasetFilters,
  type DashboardFilters,
} from "./tile-query";
import { hasRelativeDates, todayIn } from "@hypequery/embed/internal/dashboard-lib/tile-dates";
import { oneRowMeasures } from "@hypequery/embed/internal/dashboard-lib/field-catalog";
import { tileCacheKey, tileCacheTtlMs, type TileCache } from "./tile-cache";
import {
  comparisonRefused,
  memberTileScope,
  plannedTile,
  tileView,
  uncompared,
  withComparisonFallback,
} from "./tile-plan";
import { runTile, TileQueryError, type TileResult, type TileRunQuery } from "./tile-runner";

/**
 * What a viewer asks of one tile: the view it's seen through, and for
 * tables and pivots the page and sort. Nothing here widens the tile: the
 * view only adds filters, and the page is clamped to the chart's budget.
 */
export const tileRunSchema = z
  .object({
    view: z
      .object({
        filters: z.array(sharedFilterSchema).max(10).default([]),
        dateRange: dateRangeSchema.nullable().optional(),
        /** Sent by pages from before tiles compared themselves; ignored. */
        compare: z.enum(DASHBOARD_COMPARES).nullable().optional(),
      })
      .strict()
      .default({ filters: [] }),
    page: z
      .object({
        offset: z.number().int().min(0).max(MAX_TABLE_ROWS),
        limit: z.number().int().min(1).max(100),
      })
      .strict()
      .optional(),
    sort: z
      .object({ field: z.string().min(1).max(130), direction: z.enum(["asc", "desc"]) })
      .strict()
      .optional(),
    /** When the viewer asked for fresh numbers: cached results from before it run again. */
    refreshedAt: z.number().int().min(0).optional(),
  })
  .strict();

/** The tile editor's preview: a tile not saved yet, with the dashboard's display defaults. */
export const tilePreviewSchema = tileRunSchema.extend({
  tile: tileSchema,
  display: displaySchema.optional(),
});

export type TileRunBody = z.infer<typeof tileRunSchema>;

export type TileRunOutcome =
  | { readonly ok: true; readonly result: TileResult }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
      /** Core's failure category, when the semantic layer refused the query. */
      readonly category?: TileQueryError["category"];
      /** The failed gateway request, to find in Logs. */
      readonly requestId?: string;
      readonly code?: string;
      /** The gateway had no concurrency slot free (429): the viewer may try again soon. */
      readonly busy?: true;
    };

/**
 * Runs one tile on Published as the member: its query with the view's
 * filters and date range (`tileQuery`), shaped by its chart type's budget
 * (`runTile`). Only datasets the member may query run.
 */
export async function runDashboardTile(input: {
  readonly tile: AnalysisTile;
  readonly display: ChartDisplay | undefined;
  readonly body: TileRunBody;
  readonly role: string;
  readonly active: ActiveDeploymentContract | undefined;
  readonly run: TileRunQuery;
  readonly now?: Date;
  /** Results kept a short while, shared across viewers with the same data scope. */
  readonly cache?: TileCache;
  /** Where the project is published, part of the cache key. */
  readonly target?: unknown;
  /** The project's cache setting in seconds (Settings › Dashboards); null for the default. */
  readonly cacheSeconds?: number | null;
  /** The viewer's request's: they stopped waiting. */
  readonly signal?: AbortSignal;
  /** Where the tile's own run queues (`admitted`); a cached result doesn't. */
  readonly admit?: (work: () => Promise<TileResult>) => Promise<TileResult>;
}): Promise<TileRunOutcome> {
  const { tile } = input;
  const scope = memberTileScope(tile, input.role, input.active);
  if (!scope.ok) return { ok: false, status: scope.status, error: scope.error };
  return runTileWithin({
    tile,
    display: input.display,
    body: input.body,
    deployment: scope.deployment,
    filters: scope.filters,
    fields: scope.fields,
    run: input.run,
    ...(input.now ? { now: input.now } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.admit ? { admit: input.admit } : {}),
    ...(input.cache
      ? {
          cache: input.cache,
          // Everything that decides the result, and nothing about who asked beyond their data
          // scope. The role is part of it: it is the principal's role, which a dataset's
          // access roles can gate (tile-endpoint.test.ts).
          cacheScope: [
            input.target ?? null,
            scope.activationRevision,
            scope.allCustomers,
            input.role,
          ],
          cacheSeconds: input.cacheSeconds ?? null,
        }
      : {}),
  });
}

/**
 * Runs one tile against the filters and fields its caller may use: the
 * member's (`runDashboardTile`) or an embedded end user's, narrowed by their
 * permission set. The caller has already checked the tile's dataset is
 * one it may query; `run` is the caller's gateway path.
 */
export async function runTileWithin(input: {
  readonly tile: AnalysisTile;
  readonly display: ChartDisplay | undefined;
  readonly body: TileRunBody;
  readonly deployment: ProtocolDeploymentContractAnyVersion;
  /** The shared filters each dataset offers the caller. */
  readonly filters: readonly DashboardDatasetFilters[];
  /** The fields each dataset offers the caller. */
  readonly fields: readonly DashboardDatasetFields[];
  readonly run: TileRunQuery;
  readonly now?: Date;
  /** Narrows the tile's query further, e.g. by the host page's filters; it only adds filters. */
  readonly narrow?: (query: AnalysisTile["query"]) => AnalysisTile["query"];
  readonly cache?: TileCache;
  /** Who may share a cached result, the first parts of its key. Required with `cache`. */
  readonly cacheScope?: readonly unknown[];
  /** The project's cache setting in seconds, for every dataset; null for the default. */
  readonly cacheSeconds?: number | null;
  /** The caller's request's: it stopped waiting. A run shared with others carries on for them. */
  readonly signal?: AbortSignal;
  /** Queues the tile's own run, not a cached result's lookup. */
  readonly admit?: (work: () => Promise<TileResult>) => Promise<TileResult>;
}): Promise<TileRunOutcome> {
  const view = tileView(input.body.view);
  const { tile } = input;
  const period = tile.compare === "previous-year" ? "previous year" : "previous period";
  if (tile.compare && comparesTotal(tile)) return runTotalCompared(input, view, tile.compare);
  const now = input.now ?? new Date();
  if (tile.compare) {
    const catalog = input.filters.find((entry) => entry.dataset === tile.dataset);
    const reason = notComparedReason(tile, view, tileQuery(tile, view, catalog, now));
    if (reason) return notCompared(await runTileView({ ...input, now }, view), reason);
  }
  // A comparison Core refuses for this tile runs it as saved, and says so.
  const { outcome: plain, refused } = await withComparisonFallback(
    tile,
    (asked) => runTileView({ ...input, tile: asked, now }, view),
    (outcome) => !outcome.ok && comparisonRefused(outcome.category),
  );
  return plain.ok && refused && !refused.ok
    ? {
        ok: true,
        result: {
          ...plain.result,
          notes: [...plain.result.notes, `Not compared with the ${period}: ${refused.error}`],
        },
      }
    : plain;
}

/** A tile's result, saying why it isn't compared. */
const notCompared = (outcome: TileRunOutcome, reason: string): TileRunOutcome =>
  outcome.ok
    ? {
        ok: true,
        result: {
          ...outcome.result,
          notes: [...outcome.result.notes, `Not compared: ${reason}.`],
        },
      }
    : outcome;

/**
 * A number compared (`comparesTotal`): the tile over the view's range, and
 * again over the range before (`previousRange`), each measure's earlier value
 * beside it for the number to show its change. Without a range there is
 * nothing to compare, and the tile says so.
 */
async function runTotalCompared(
  input: Parameters<typeof runTileWithin>[0],
  view: DashboardFilters,
  compare: NonNullable<AnalysisTile["compare"]>,
): Promise<TileRunOutcome> {
  const tile = uncompared(input.tile);
  const now = input.now ?? new Date();
  const current = await runTileView({ ...input, tile, now }, view);
  if (!current.ok) return current;
  const period = compare === "previous-year" ? "previous year" : "previous period";
  const catalog = input.filters.find((entry) => entry.dataset === tile.dataset);
  const plan = tileQuery(tile, view, catalog, now);
  if (!view.dateRange || !plan.appliesDate)
    return notCompared(current, notComparedReason(input.tile, view, plan)!);
  const earlier = await runTileView(
    { ...input, tile, now },
    { ...view, dateRange: previousRange(view.dateRange, now, compare) },
  );
  if (!earlier.ok)
    return {
      ok: true,
      result: {
        ...current.result,
        notes: [...current.result.notes, `Not compared with the ${period}: ${earlier.error}`],
      },
    };
  const { chart } = plannedTile({
    tile,
    view,
    catalog,
    fields: input.fields,
    display: input.display,
    now,
  });
  const measures = chart.y?.length ? chart.y : (tile.query.measures ?? []);
  const [row = {}] = current.result.rows;
  const [before = {}] = earlier.result.rows;
  return {
    ok: true,
    result: {
      ...current.result,
      rows: [
        {
          ...row,
          ...Object.fromEntries(measures.map((m) => [`${m}_previous`, before[m] ?? null])),
        },
      ],
      chart: {
        ...chart,
        previous: Object.fromEntries(measures.map((m) => [`${m}_previous`, { of: m, period }])),
      },
    },
  };
}

async function runTileView(
  input: Parameters<typeof runTileWithin>[0],
  view: DashboardFilters,
): Promise<TileRunOutcome> {
  const { tile, body, fields } = input;
  const catalog = input.filters.find((entry) => entry.dataset === tile.dataset);
  const shape = datasetShape(input.deployment, tile.dataset);
  const now = input.now ?? new Date();
  const { plan, chart: model } = plannedTile({
    tile,
    view,
    catalog,
    fields,
    display: input.display,
    now,
  });
  const chart =
    model.additive || !shape?.additive ? model : { ...model, additive: [...shape.additive] };
  const base = input.narrow ? input.narrow(plan.query) : plan.query;
  const timeFields = new Set(
    (fields.find((entry) => entry.dataset === tile.dataset)?.dimensions ?? [])
      .filter((dimension) => dimension.type === "timestamp" || dimension.type === "date")
      .map((dimension) => dimension.name),
  );
  const range = plan.appliesDate && view.dateRange ? resolveDateRange(view.dateRange, now) : null;
  const oneRow = oneRowMeasures(fields.find((entry) => entry.dataset === tile.dataset));
  const request = {
    ...(body.page ? { page: body.page } : {}),
    ...(body.sort ? { sort: body.sort } : {}),
  };
  const run = (signal = input.signal) => {
    const work = () =>
      runTile({
        tile,
        chart,
        base,
        catalog,
        timeFields,
        range,
        request,
        run: input.run,
        oneRow,
        ...(signal ? { signal } : {}),
      });
    return input.admit ? input.admit(work) : work();
  };
  try {
    // The chart the comparison drew, so the viewer draws the same one.
    const withChart = (result: TileResult): TileResult =>
      plan.compared ? { ...result, chart } : result;
    if (!input.cache || !input.cacheScope) return { ok: true, result: withChart(await run()) };
    const key = tileCacheKey([
      ...input.cacheScope,
      tile.dataset,
      base,
      chart,
      [...timeFields],
      range,
      request,
      // A relative range resolves by the day it runs, in the query's zone: a
      // result cached yesterday for "last 7 days" doesn't answer today.
      ...(hasRelativeDates(base.filters) ? [todayIn(now, base.timezone)] : []),
    ]);
    // The project's setting decides how long, bounded by the dataset's freshness.
    const ttl = tileCacheTtlMs(
      input.deployment.datasets.find((candidate) => String(candidate.name) === tile.dataset),
      typeof input.cacheSeconds === "number" ? input.cacheSeconds * 1_000 : null,
    );
    // Shared with any viewer asking the same at once: it runs with the cache's signal, not this one's.
    const { result } = await input.cache.through(
      key,
      body.refreshedAt ?? 0,
      run,
      ttl,
      input.signal,
    );
    return { ok: true, result: withChart(result) };
  } catch (error) {
    if (error instanceof TileQueryError)
      return {
        ok: false,
        status: error.status >= 400 ? error.status : 502,
        error: error.message,
        ...(error.category ? { category: error.category } : {}),
        ...(error.requestId ? { requestId: error.requestId } : {}),
        ...(error.code ? { code: error.code } : {}),
        ...(error.busy ? { busy: error.busy } : {}),
      };
    throw error;
  }
}
