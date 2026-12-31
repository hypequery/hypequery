import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { listProjectDrafts, type DraftSummary } from "@/lib/deployments/drafts";
import { getCurrentPublishedVersion } from "@/lib/deployments/versions";
import { currentRowsAnswerNotes } from "@/lib/datasets/current-rows";
import { can } from "@/lib/organizations/capabilities";
import { assistantUnavailable } from "@/lib/entitlements/assistant-key";
import { publishedDataSummary, publishedStarterChips } from "./published-starters";

/**
 * What a Production chat needs beyond its thread, for a member: the
 * starters and summary, the drafts a change can continue in, and the
 * datasets after `@`. Without a deployment the chat offers its generic
 * starters.
 */
export function publishedChatProps(
  deployment: ProtocolDeploymentContractAnyVersion | undefined,
  drafts: readonly DraftSummary[],
  role: string,
) {
  return {
    published: true,
    ...(deployment
      ? {
          starters: publishedStarterChips(deployment, role),
          summary: publishedDataSummary(deployment, role),
        }
      : {}),
    drafts: drafts
      .filter((draft) => draft.source === "chat")
      .map((draft) => ({ id: draft.id, name: draft.name })),
    datasets: deployment?.datasets.map((dataset) => dataset.name) ?? [],
    datasetNotes: currentRowsAnswerNotes(deployment?.datasets ?? []),
    // Analysts don't see the data model: no dataset names, nothing that changes it.
    modelHidden: !can(role, "deployment:publish"),
    assistantUnavailable: assistantUnavailable(),
  };
}

/** `publishedChatProps` for a project, read now. Null when nothing is published. */
export async function loadPublishedChatProps(
  target: ProvisionedDeploymentTarget,
  role: string,
  userId: string,
) {
  const [version, active, drafts] = await Promise.all([
    getCurrentPublishedVersion(target.project.id),
    readMemberContract({ projectId: target.project.id, userId }, target.target),
    can(role, "deployment:publish") ? listProjectDrafts(target.project.id) : Promise.resolve([]),
  ]);
  if (!version.currentVersion || !active) return null;
  // A draft holds the whole model, so there is none to continue in for a member who can't see it.
  return publishedChatProps(active.deployment, active.limitedForMember ? [] : drafts, role);
}

export type PublishedChatData = ReturnType<typeof publishedChatProps>;
