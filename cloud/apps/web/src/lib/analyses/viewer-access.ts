import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import { analysisHiddenFromViewer } from "./permission";
import type * as Store from "./store";

/**
 * An analysis the end user may open: their own, or one shared in their
 * tenant that shows nothing their permission set hides. A viewer without
 * that coverage gets "no-access"; one outside the tenant, or with no such
 * analysis, "not-found". Drift isn't a coverage problem: broken tiles show
 * as broken. Shared by reading an analysis and running its tiles.
 */
export async function readAnalysisForViewer(
  store: Pick<typeof Store, "readVisibleAnalysis">,
  viewer: Store.AnalysisOwner,
  analysisId: string,
  permission: EmbedPermissionSetDatasets,
  readDeployment: () => Promise<ProtocolDeploymentContractAnyVersion | undefined>,
) {
  const found = await store.readVisibleAnalysis(viewer, analysisId);
  if (!found) return "not-found" as const;
  if (
    found.access === "viewer" &&
    analysisHiddenFromViewer(found.document, permission, await readDeployment())
  )
    return "no-access" as const;
  return found;
}
