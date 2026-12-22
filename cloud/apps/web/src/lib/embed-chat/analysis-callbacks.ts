import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { sharedFiltersHidden, tilesOutsidePermission } from "@/lib/analyses/permission";
import type * as AnalysesStore from "@/lib/analyses/store";
import { bindAnalysisTools, MAX_ANALYSIS_WRITES_PER_TURN } from "@/lib/analyses/tool-callbacks";
import type { AnalysisToolCallbacks } from "@/lib/analyses/tools";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";

const NOT_FOUND = "There is no analysis with that id. Use list_analyses.";

/** As the end user's own saves refuse it (`analysisOutsidePermission`). */
const HIDDEN_FILTER =
  "A shared filter uses a field that isn't available to this user. Use only filters the catalog lists.";

function unavailable(tiles: readonly AnalysisDocument["tiles"][number][]) {
  const named = tiles
    .slice(0, 5)
    .map((tile) => `${tile.id} (${JSON.stringify(tile.title)})`)
    .join(", ");
  return (
    `These tiles use a dataset or field that isn't available to this user: ${named}. ` +
    "Use only what the catalog lists."
  );
}

/** Tiles that are new or differ from the stored ones: the only ones an edit can introduce. */
function changedTiles(before: AnalysisDocument, after: AnalysisDocument) {
  const stored = new Map(before.tiles.map((tile) => [tile.id, JSON.stringify(tile)]));
  return after.tiles.filter((tile) => stored.get(tile.id) !== JSON.stringify(tile));
}

/**
 * The assistant's analysis tools, bound to one end user for one turn: the
 * same owner, permission-set, cap and revision checks as the end user's own
 * saves, with changes recorded as made by the assistant.
 */
export function analysisToolCallbacks(context: {
  readonly owner: AnalysesStore.AnalysisOwner;
  readonly permission: EmbedPermissionSetDatasets;
  readonly deployment: ProtocolDeploymentContractAnyVersion;
  readonly store: typeof AnalysesStore;
}): AnalysisToolCallbacks {
  const { owner, permission, deployment, store } = context;
  return bindAnalysisTools({
    async list() {
      return (await store.listAnalyses(owner)).map((analysis) => ({
        id: analysis.id,
        title: analysis.title,
        tileCount: Number(analysis.tileCount),
      }));
    },
    read: (analysisId) => store.readAnalysis(owner, analysisId),
    async problem(before, after) {
      // Tiles already saved stay as they are (drift shows them as broken);
      // only what this edit adds or changes has to fit the permission set.
      const outside = tilesOutsidePermission(
        before ? changedTiles(before, after) : after.tiles,
        permission,
        deployment,
      );
      if (outside.length > 0) return unavailable(outside);
      // Likewise for shared filters: refused once this edit makes one hidden.
      if (
        sharedFiltersHidden(after, permission, deployment) &&
        !(before && sharedFiltersHidden(before, permission, deployment))
      )
        return HIDDEN_FILTER;
      return null;
    },
    atCap: async () => (await store.countAnalyses(owner)) >= store.MAX_ANALYSES_PER_OWNER,
    create: (document) => store.createAnalysis(owner, document, "assistant"),
    save: (analysisId, document, revision) =>
      store.saveAnalysis(owner, analysisId, document, revision, "assistant"),
    writeBudget: {
      max: MAX_ANALYSIS_WRITES_PER_TURN,
      message: "That's as many changes as one message can make. Tell the user what you did.",
    },
    refusals: {
      notFound: NOT_FOUND,
      stale: "The user changed this analysis just now. Read it again with get_analysis and retry.",
      atCap: "The user has as many analyses as they can keep. Ask them to delete one first.",
      invalid: (issue) =>
        `The analysis is invalid: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "check the tiles"}.`,
      moved: (current, read) =>
        `The analysis is at revision ${current} now, not ${read}: the user changed it. Read it again with get_analysis and retry.`,
    },
  });
}
