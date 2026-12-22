import type { AnalysisTile, ChartDisplay } from "@/lib/analyses/document";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { can } from "@/lib/organizations/capabilities";
import { chartWithModel } from "./chart-labels";
import { dashboardFieldCatalog, type DashboardDatasetFields } from "./field-catalog";
import { dashboardFilterCatalog } from "./filter-catalog";
import {
  comparedChart,
  tileQuery,
  type DashboardDatasetFilters,
  type DashboardFilters,
} from "./tile-query";
import type { TileQueryError } from "./tile-runner";

/**
 * What a tile's run and its download share, so the file holds what
 * the tile draws: which datasets the member may query, the view as the tile
 * reads it, the tile's query and chart through that view, and running as
 * saved when Core refuses the dashboard's comparison for this tile.
 */

/** The live contract as one member may query it, or why the tile can't run for them. */
export function memberTileScope(
  tile: AnalysisTile,
  role: string,
  active: ActiveDeploymentContract | undefined,
) {
  if (!active) return { ok: false as const, status: 409, error: "Nothing is published yet." };
  const allCustomers = can(role, "data:all-customers");
  const queryable = new Set(memberQueryableDatasets(active.deployment, allCustomers));
  if (!queryable.has(tile.dataset))
    return {
      ok: false as const,
      status: 404,
      error: `There is no dataset named "${tile.dataset}".`,
    };
  return {
    ok: true as const,
    deployment: active.deployment,
    activationRevision: active.activationRevision,
    allCustomers,
    filters: dashboardFilterCatalog(active.deployment, queryable),
    fields: dashboardFieldCatalog(active.deployment, queryable, allCustomers),
  };
}

/** The viewer's view as the tile reads it: what they didn't set is null. */
export function tileView(view: {
  readonly filters: DashboardFilters["filters"];
  readonly dateRange?: DashboardFilters["dateRange"];
}): DashboardFilters {
  return { filters: view.filters, dateRange: view.dateRange ?? null };
}

/** The tile's query through one view (`tileQuery`), and the chart that draws it. */
export function plannedTile(input: {
  readonly tile: AnalysisTile;
  readonly view: DashboardFilters;
  readonly catalog: DashboardDatasetFilters | undefined;
  readonly fields: readonly DashboardDatasetFields[];
  readonly display: ChartDisplay | undefined;
  readonly now: Date;
}) {
  const { tile } = input;
  const plan = tileQuery(tile, input.view, input.catalog, input.now);
  // Compared, each measure draws beside its earlier value; the saved tile is unchanged.
  const drawn = plan.compared
    ? { ...tile, query: plan.query, chart: comparedChart(tile.chart, plan.query, plan.compared) }
    : tile;
  return { plan, chart: chartWithModel(drawn, input.fields, input.display) };
}

/**
 * Whether Core refused a compared query for what it asks (a measure it can't
 * shift, a release without calculations), so the tile can run as saved. Not
 * an access, limit or availability failure: those would refuse it uncompared too.
 */
export const comparisonRefused = (category: TileQueryError["category"]) =>
  category === "input-invalid" || category === "unsupported-capability";

/** The tile without its comparison: as it runs when Core refuses it, or for the range before. */
export function uncompared(tile: AnalysisTile): AnalysisTile {
  const rest = { ...tile };
  delete rest.compare;
  return rest;
}

/**
 * Runs the tile. Its comparison adds a calculation Core may refuse for it (a
 * measure it can't shift): then it runs as saved, and `refused` is the
 * compared outcome, to say so.
 */
export async function withComparisonFallback<T>(
  tile: AnalysisTile,
  attempt: (tile: AnalysisTile) => Promise<T>,
  /** The comparison's own refusal (`comparisonRefused`), not any failure. */
  isRefused: (outcome: T) => boolean,
): Promise<{ readonly outcome: T; readonly refused?: T }> {
  const compared = await attempt(tile);
  if (!tile.compare || !isRefused(compared)) return { outcome: compared };
  return { outcome: await attempt(uncompared(tile)), refused: compared };
}
