import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getCurrentPublishedVersion } from "@/lib/deployments/versions";
import { currentRowsAnswerNotes } from "@/lib/datasets/current-rows";
import { can } from "@/lib/organizations/capabilities";
import { publishedDataSummary, publishedStarterChips } from "./published-starters";

/**
 * What a Production chat needs beyond its thread, for a member: the
 * starters and summary, the drafts a change can continue in, and the
 * datasets after `@`, as the chat page gives them, for a dashboard's chat
 * opened in place. Null when nothing is published.
 */
export async function loadPublishedChatProps(target: ProvisionedDeploymentTarget, role: string) {
  const editor = can(role, "deployment:publish");
  const [version, active, drafts] = await Promise.all([
    getCurrentPublishedVersion(target.project.id),
    readActiveDeploymentContract(target.target),
    editor ? listProjectDrafts(target.project.id) : Promise.resolve([]),
  ]);
  if (!version.currentVersion || !active) return null;
  return {
    published: true,
    starters: publishedStarterChips(active.deployment, role),
    summary: publishedDataSummary(active.deployment, role),
    drafts: drafts
      .filter((draft) => draft.source === "chat")
      .map((draft) => ({ id: draft.id, name: draft.name })),
    datasets: active.deployment.datasets.map((dataset) => dataset.name),
    datasetNotes: currentRowsAnswerNotes(active.deployment.datasets),
    // Analysts don't see the data model: no dataset names, nothing that changes it.
    modelHidden: !editor,
  };
}

export type PublishedChatData = NonNullable<Awaited<ReturnType<typeof loadPublishedChatProps>>>;
