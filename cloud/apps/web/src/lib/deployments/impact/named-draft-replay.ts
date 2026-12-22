import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { replayDraftUsage } from "./replay-service";

export type NamedDraftReplay =
  | { readonly status: "replayed"; readonly replay: Awaited<ReturnType<typeof replayDraftUsage>> }
  /** The draft has no saved staging release to compare. */
  | { readonly status: "not-saved" }
  /** The saved release or Production moved since the impact report was read. */
  | { readonly status: "moved" };

/**
 * Replays recent queries against a named draft's saved release and Production,
 * when both are still the ones the reviewer read. The dashboard's replay route
 * and `drafts.replay` both call this with a draft they authorized.
 */
export async function replayNamedDraft(input: {
  request: Request;
  resource: {
    readonly target: ProvisionedDeploymentTarget;
    readonly named: { readonly latestReleaseIdentity: string | null };
  };
  draftId: string;
  publishedRevision: string;
  releaseIdentity: string;
  /** The reviewer the route or operation authenticated; queries run as them. */
  member: { userId: string };
}): Promise<NamedDraftReplay> {
  const { resource } = input;
  if (!resource.named.latestReleaseIdentity) return { status: "not-saved" };
  if (
    resource.named.latestReleaseIdentity !== input.releaseIdentity ||
    resource.target.project.currentRevision !== input.publishedRevision
  )
    return { status: "moved" };
  const [published, draft] = await Promise.all([
    readPublishedDeploymentContract(resource.target.target),
    readDraftDeploymentContract(resource.target.target.project, input.draftId),
  ]);
  if (
    !published ||
    !draft ||
    draft.projectId !== resource.target.project.id ||
    published.activationRevision !== input.publishedRevision ||
    draft.releaseIdentity !== input.releaseIdentity
  )
    return { status: "moved" };
  return {
    status: "replayed",
    replay: await replayDraftUsage({
      request: input.request,
      projectId: resource.target.project.id,
      target: resource.target.target,
      draftId: input.draftId,
      published,
      draft,
      member: input.member,
    }),
  };
}
