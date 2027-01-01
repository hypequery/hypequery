import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { brokenSharedFilters, brokenTiles } from "@/lib/analyses/drift";
import { bindAnalysisTools, MAX_ANALYSIS_WRITES_PER_TURN } from "@/lib/analyses/tool-callbacks";
import type { AnalysisToolCallbacks } from "@/lib/analyses/tools";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import { dashboardDefaultsResult, pinnedFilterCoverage } from "./defaults";
import { describeDashboardChange, type ChangeLine } from "./describe";
import { dashboardFilterCatalog } from "./tile-query";
import { tenantScopedDatasets, tenantScopedMessage } from "./live-state";
import type * as Store from "./store";

/**
 * What the assistant changed on a dashboard in one tool call: stored on the
 * chat turn for its change card, and what Undo restores (`fromRevision`).
 * `opened` (open_analysis) changed nothing: it only opens the dashboard beside
 * the chat at its current revision, so it is never stored or shown as a change.
 */
export type DashboardChange = {
  readonly action: "created" | "updated" | "opened";
  readonly dashboardId: string;
  readonly title: string;
  /** The revision the change replaced; absent for a new dashboard. */
  readonly fromRevision?: number;
  readonly revision: number;
  readonly summary: readonly ChangeLine[];
};

/**
 * The analysis tools bound to the app's dashboards: the assistant
 * reads and edits the member's own dashboards for them (decision 0022 §5;
 * dashboards others shared are read-only, so it never sees them), under the
 * same revision guard and tenant refusal as their own edits, and every
 * version it saves is marked as the assistant's. A tile naming a field
 * Published doesn't have is refused back to the model, so it offers a draft
 * instead of inventing one. With `threadId`, every dashboard the chat creates
 * or changes makes that chat its home, which "Edit with chat" reopens.
 */
export function dashboardToolCallbacks(input: {
  readonly scope: Store.DashboardScope;
  readonly userId: string;
  readonly readContract: () => Promise<ProtocolDeploymentContractAnyVersion | null>;
  /** The Production chat this turn runs in: the home of what it changes. */
  readonly threadId?: string;
  readonly store?: typeof Store;
  /** The member holds `data:all-customers`: tenant-scoped tiles are allowed (decision 0022). */
  readonly allCustomers: boolean;
}): { callbacks: AnalysisToolCallbacks; drain: () => DashboardChange[] } {
  const { scope, userId, threadId } = input;
  const viewer: Store.DashboardViewer = { ...scope, userId };
  const store = async () => input.store ?? (await import("./store"));
  let changes: DashboardChange[] = [];
  /** The link is a convenience: a failure to record it never fails the change. */
  async function makeHome(dashboards: typeof Store, dashboardId: string) {
    if (!threadId) return;
    await dashboards.setDashboardHomeThread(viewer, dashboardId, threadId).catch((error) => {
      console.error("Recording a dashboard's chat failed.", error);
    });
  }

  /** Each of the document's filters as the data model labels it ("Project", not `project.name`). */
  async function filterLabels(document: AnalysisDocument): Promise<Map<string, string>> {
    const deployment = await input.readContract().catch(() => null);
    if (!deployment) return new Map();
    const catalog = dashboardFilterCatalog(
      deployment,
      new Set(document.tiles.map((tile) => tile.dataset)),
      new Set(memberQueryableDatasets(deployment, input.allCustomers)),
    );
    return new Map(
      catalog.flatMap((entry) => entry.filters.map((filter) => [filter.name, filter.label])),
    );
  }

  /**
   * Why the document can't be saved: tenant-scoped datasets, fields Published
   * lacks, or dashboard filters no tile's dataset declares.
   */
  async function problem(before: AnalysisDocument | null, after: AnalysisDocument) {
    const deployment = await input.readContract();
    if (!deployment) return "Nothing is published yet, so dashboards can't be changed.";
    const scoped = input.allCustomers
      ? null
      : tenantScopedMessage(tenantScopedDatasets(after, deployment));
    if (scoped) return scoped;
    const queryable = new Set(memberQueryableDatasets(deployment, input.allCustomers));
    // A tile already broken stays as it is, but this edit may not break it further.
    const already = new Map(
      (before ? brokenTiles(before, deployment, queryable) : []).map((tile) => [tile.tileId, tile]),
    );
    const datasetOf = (document: AnalysisDocument | null, tileId: string) =>
      document?.tiles.find((tile) => tile.id === tileId)?.dataset;
    const fresh = brokenTiles(after, deployment, queryable).filter((tile) => {
      const was = already.get(tile.tileId);
      return (
        !was ||
        datasetOf(before, tile.tileId) !== datasetOf(after, tile.tileId) ||
        tile.missing.some((name) => !was.missing.includes(name))
      );
    });
    if (fresh.length > 0) {
      const named = fresh.map((broken) => {
        const tile = after.tiles.find((item) => item.id === broken.tileId);
        return broken.reason === "dataset-unavailable"
          ? `"${tile?.title}" uses dataset "${tile?.dataset}", which isn't queryable on Published`
          : `"${tile?.title}" uses ${broken.missing.join(", ")}, which Published doesn't have`;
      });
      return `${named.join("; ")}. Use only fields from get_model. If the user needs one that doesn't exist, offer the change with propose_draft or request_metric, whichever you have.`;
    }
    // Only filters this edit breaks: ones already broken stay, as tiles do.
    const brokenBefore = new Set(before ? brokenSharedFilters(before, deployment, queryable) : []);
    const filters = brokenSharedFilters(after, deployment, queryable).filter(
      (name) => !brokenBefore.has(name),
    );
    if (filters.length === 0) return null;
    const available = [
      ...new Set(
        dashboardFilterCatalog(
          deployment,
          new Set(after.tiles.map((tile) => tile.dataset)),
          queryable,
        ).flatMap((entry) => entry.filters.map((filter) => filter.name)),
      ),
    ];
    return `No tile's dataset has the filter ${filters.map((name) => `"${name}"`).join(", ")}, so it would filter nothing. ${
      available.length
        ? `Filters these tiles have: ${available.join(", ")}.`
        : "These tiles have no filters."
    } Change the dashboard's filters with set_filters in the same edit.`;
  }

  const callbacks = bindAnalysisTools<Store.StoredDashboard>({
    async list() {
      const dashboards = await (await store()).listDashboards(viewer);
      return dashboards
        .filter((dashboard) => dashboard.mine)
        .map((dashboard) => ({
          id: dashboard.id,
          title: dashboard.title,
          tileCount: dashboard.tileTypes.length,
        }));
    },
    async read(id) {
      const found = await (await store()).readDashboard(viewer, id);
      return found?.mine ? found : null;
    },
    problem,
    // Opens with a date range on trends, and only filters its tiles' datasets declare.
    async prepare(document) {
      const deployment = await input.readContract();
      return deployment
        ? dashboardDefaultsResult(
            document,
            deployment,
            new Set(memberQueryableDatasets(deployment, input.allCustomers)),
          )
        : document;
    },
    // An edit keeps only pins some tile's dataset declares, and says which tiles each
    // filter and the date range reach, so the model never guesses why a tile didn't change.
    async prepareUpdate(after) {
      if (!after.pinnedFilters?.length && !after.filters.length && !after.dateRange) return after;
      const deployment = await input.readContract();
      return deployment
        ? pinnedFilterCoverage(
            after,
            deployment,
            new Set(memberQueryableDatasets(deployment, input.allCustomers)),
          )
        : after;
    },
    async atCap() {
      const dashboards = await store();
      return (await dashboards.countDashboards(scope)) >= dashboards.MAX_DASHBOARDS_PER_PROJECT;
    },
    create: async (document) => (await store()).createDashboard(viewer, document, "assistant"),
    save: async (id, document, revision) =>
      (await store()).saveDashboard(viewer, id, document, revision, "assistant"),
    // As in the embed: each save is a write and a version row.
    writeBudget: {
      max: MAX_ANALYSIS_WRITES_PER_TURN,
      message: "That's as many changes as one message can make. Tell the user what you did.",
    },
    async created(created) {
      await makeHome(await store(), created.id);
      const labels = await filterLabels(created.document);
      changes.push({
        action: "created",
        dashboardId: created.id,
        title: created.title,
        revision: created.revision,
        summary: describeDashboardChange(null, created.document, labels),
      });
    },
    async updated(current, saved, revision) {
      await makeHome(await store(), current.id);
      const labels = await filterLabels(saved.document);
      changes.push({
        action: "updated",
        dashboardId: current.id,
        title: saved.title,
        fromRevision: revision,
        revision: saved.revision,
        summary: describeDashboardChange(current.document, saved.document, labels),
      });
    },
    refusals: {
      notFound: "There is no dashboard with that id. Use list_analyses.",
      stale: "Someone saved the dashboard at the same moment. Read it again.",
      atCap: "This project has too many dashboards. Ask the user to delete one first.",
      invalid: (issue) => `The dashboard is invalid: ${issue?.message ?? "unknown"}.`,
      moved: (current) =>
        `The dashboard changed since you read it (now revision ${current}). Read it again with get_analysis.`,
    },
  });
  return {
    callbacks,
    drain() {
      const drained = changes;
      changes = [];
      return drained;
    },
  };
}
