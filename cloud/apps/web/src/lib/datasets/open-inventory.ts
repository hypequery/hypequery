import type { AnyContract } from "@/lib/contracts";
import { memberDatasetAccess } from "@/lib/dataset-access/member";
import { withoutDatasets } from "@/lib/dataset-access/narrow";
import type { DatasetWorkspace } from "./overview";

/**
 * The Data Model as one member may see it: without the datasets closed to
 * them, nor the release's source files, which define all of them.
 */
export async function openInventory(
  member: { readonly projectId: string; readonly userId: string },
  workspace: DatasetWorkspace,
): Promise<DatasetWorkspace> {
  const { viewing } = workspace;
  if (!viewing) return workspace;
  // Only the datasets of a contract are read here.
  const contract = { datasets: viewing.datasets } as AnyContract;
  const { closed } = await memberDatasetAccess(member, contract);
  if (closed.size === 0) return workspace;
  const { datasets } = withoutDatasets(contract, closed);
  return {
    ...workspace,
    viewing: {
      ...viewing,
      datasets,
      datasetNames: datasets.map((dataset) => String(dataset.name)),
      source: null,
    },
  };
}
