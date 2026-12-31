import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { brokenTiles } from "@/lib/analyses/drift";

type Contract = ProtocolDeploymentContractAnyVersion;

export type BrokenDashboardTile = {
  readonly tileId: string;
  readonly title: string;
  /** The fields the draft takes away; empty when the whole dataset goes. */
  readonly missing: readonly string[];
};

export type BrokenDashboard = {
  readonly id: string;
  readonly title: string;
  readonly mine: boolean;
  readonly tiles: readonly BrokenDashboardTile[];
};

/**
 * The dashboards a publish would break: tiles that run on Published
 * today and wouldn't on the draft. A tile already broken stays out, so the
 * list is only what this publish does. Dashboards the viewer can't open
 * (private, or limited to groups they aren't in) are counted, never named:
 * their titles aren't the publisher's to read.
 */
export type DashboardBreakage = {
  readonly dashboards: readonly BrokenDashboard[];
  /** Dashboards the viewer can't open that lose tiles. */
  readonly privateCount: number;
  /** Tiles that would break, across every dashboard, ones the viewer can't open included. */
  readonly tileCount: number;
};

export function dashboardsBrokenBy(
  dashboards: readonly {
    readonly id: string;
    readonly title: string;
    readonly document: AnalysisDocument;
    /** The viewer may open it, so may be told its title. */
    readonly visible: boolean;
    readonly createdById: string | null;
  }[],
  before: Contract,
  after: Contract,
  viewerUserId: string,
): DashboardBreakage {
  const named: BrokenDashboard[] = [];
  let privateCount = 0;
  let tileCount = 0;
  for (const dashboard of dashboards) {
    const already = new Set(brokenTiles(dashboard.document, before).map((tile) => tile.tileId));
    const titles = new Map(dashboard.document.tiles.map((tile) => [tile.id, tile.title]));
    const newly = brokenTiles(dashboard.document, after)
      .filter((tile) => !already.has(tile.tileId))
      .map((tile) => ({
        tileId: tile.tileId,
        title: titles.get(tile.tileId) || "Untitled tile",
        missing: tile.missing,
      }));
    if (newly.length === 0) continue;
    tileCount += newly.length;
    const mine = dashboard.createdById === viewerUserId;
    if (!dashboard.visible) {
      privateCount += 1;
      continue;
    }
    named.push({ id: dashboard.id, title: dashboard.title, mine, tiles: newly });
  }
  return { dashboards: named, privateCount, tileCount };
}
