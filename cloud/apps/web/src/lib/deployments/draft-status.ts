import { prepareAuthoredContract } from "@/lib/contracts";
import { businessContextIdentity } from "@/lib/semantic-draft/draft/business-context";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";

/**
 * A named draft's state, in one place for the drafts list, its table and the
 * review page:
 * - archived: published (or put away) and read-only.
 * - unsaved: nothing has been saved to staging yet.
 * - live: Production serves the saved release and the working copy has nothing more.
 * - behind: Production moved since the draft was based; update it before publishing.
 * - changes: the working copy differs from what is saved or live (e.g. held
 *   measures a partial publish left behind).
 * - ready: a saved release waiting for review.
 */
export type DraftStatus = "archived" | "unsaved" | "live" | "behind" | "changes" | "ready";

/** Something else was published since the draft was based. */
export function isDraftBehind(baseRevision: string | null, currentRevision: string | null) {
  return baseRevision !== currentRevision;
}

function contractIdentity(contract: unknown): string | null {
  try {
    return prepareAuthoredContract(contract).identity;
  } catch {
    return null;
  }
}

/**
 * The working copy holds changes its saved release doesn't (none without a
 * working copy): its contract, or the documents a publish writes with it
 * (business context, KPIs and glossary, `business-context.json`). Both compare
 * by identity, so "changed" means exactly "saving would write a different bundle".
 */
export function hasWorkingChanges(
  working:
    | { readonly contract: unknown; readonly businessProfile?: BusinessProfile | null }
    | null
    | undefined,
  saved: {
    /** The saved bundle's `deployment.json` identity; null before the first save. */
    readonly contractIdentity: string | null | undefined;
    /** Its `business-context.json` identity; null when the bundle carries none. */
    readonly contextIdentity: string | null | undefined;
  },
) {
  if (!working) return false;
  if (!saved.contractIdentity || contractIdentity(working.contract) !== saved.contractIdentity)
    return true;
  return businessContextIdentity(working.businessProfile) !== (saved.contextIdentity ?? null);
}

export function draftStatus(input: {
  readonly archived: boolean;
  readonly latestReleaseIdentity: string | null;
  readonly currentReleaseIdentity: string | null;
  readonly baseRevision: string | null;
  readonly currentRevision: string | null;
  readonly workingChanges: boolean;
}): DraftStatus {
  if (input.archived) return "archived";
  if (input.latestReleaseIdentity === null) return "unsaved";
  if (input.latestReleaseIdentity === input.currentReleaseIdentity && !input.workingChanges)
    return "live";
  if (isDraftBehind(input.baseRevision, input.currentRevision)) return "behind";
  if (input.workingChanges) return "changes";
  return "ready";
}

/** The older three-valued status (`drafts.list`, workspace switchers), from the same answer. */
export function coarseDraftStatus(status: DraftStatus): "live" | "ready" | "unsaved" {
  return status === "live" || status === "unsaved" ? status : "ready";
}

/** Rows a member can open the review for: there is a saved release that isn't simply live. */
export function isDraftReviewable(status: DraftStatus) {
  return status === "ready" || status === "changes" || status === "behind";
}

/**
 * Why a draft can't be renamed or deleted, or null when it can. Shared by the
 * drafts table and the server (the route and the registry operations).
 */
export function draftManagementRefusal(
  action: "rename" | "delete",
  draft: {
    readonly source: "code" | "chat";
    readonly archived: boolean;
    /** The project's live revision: null before the first publish. */
    readonly currentRevision: string | null;
    /** The draft's saved release is the one Production serves. */
    readonly releaseIsLive: boolean;
  },
): string | null {
  // Before the first publish a chat draft is the one working copy (0014 §3).
  if (draft.source === "chat" && draft.currentRevision === null && !draft.archived)
    return "This is the project's working draft until its first publish, so it can't be renamed or deleted.";
  if (action === "rename" && draft.archived) return "An archived draft can't be renamed.";
  if (action === "delete" && draft.releaseIsLive)
    return "This draft's release is live in Production, so it can't be deleted.";
  return null;
}
