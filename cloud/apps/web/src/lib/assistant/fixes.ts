import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

import {
  CAUSE_LABELS,
  contractWithFix,
  fixDiff,
  fixTargetLine,
  profileWithFix,
  type Cause,
  type Fix,
} from "@/lib/chat-record/fix";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { changeSetOf } from "@/lib/semantic-draft/review/change-set";
import { stagedContract } from "./changes";
import type { ThreadEntry, ThreadTurn, TurnChanges } from "./threads";

/** The flagged answer a fix came from, pinned on the draft chat's turn. */
export type FixSource = {
  readonly answerId: string;
  readonly recordId: string;
  readonly title?: string;
  readonly cause?: Cause;
};

/** A fix as a pending change set on a draft chat, or why it can't be one. */
export function fixTurn(input: {
  readonly draft: {
    readonly contract: ProtocolDeploymentContractAnyVersion;
    readonly businessProfile: BusinessProfile;
  };
  readonly entries: readonly ThreadEntry[];
  readonly fix: Fix;
  readonly source: FixSource;
  readonly now?: Date;
  /** Saved straight into the draft from the Explain panel, not proposed for approval. */
  readonly applied?: boolean;
}): ThreadTurn | string {
  const { fix, source } = input;
  // What the member decides on: the working copy with earlier pending proposals on top.
  const base = stagedContract(input.draft.contract, input.entries);
  const after = contractWithFix(base, fix) ?? base;
  const profileAfter = profileWithFix(input.draft.businessProfile, fix);
  if (changeSetOf(base, after).rows.length === 0 && !profileAfter)
    return "This fix changes nothing a draft holds.";
  const changes: TurnChanges = {
    before: base,
    after,
    status: "pending",
    ...(profileAfter ? { profileBefore: input.draft.businessProfile, profileAfter } : {}),
  };
  const diff = fixDiff(fix);
  return {
    kind: "turn",
    user: `Fix from a flagged answer${source.title ? `: ${source.title}` : ""}`,
    replies: [
      `${source.cause ? `${CAUSE_LABELS[source.cause]}. ` : ""}${fixTargetLine(fix, input.draft.businessProfile)}: ${diff.lines.join("; ")}. ${input.applied ? "Saved into this draft from an answer's explanation; it goes live when the draft is published." : "Review it below; nothing is in the draft until you apply it."}`,
    ],
    steps: [],
    changes,
    fix: {
      answerId: source.answerId,
      recordId: source.recordId,
      ...(source.title ? { title: source.title } : {}),
      ...(source.cause ? { cause: CAUSE_LABELS[source.cause] } : {}),
    },
    at: (input.now ?? new Date()).toISOString(),
  };
}

/** Why a fix couldn't be staged; the message can be shown as is. */
export class FixStagingError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 422,
  ) {
    super(message);
    this.name = "FixStagingError";
  }
}

/**
 * A correction from an answer's explanation, saved straight
 * into the draft the member chose: submitting the form is their decision, so
 * the change is applied to the working copy through the same checks and
 * revision guard as the Data Model, and the draft's chat records it as an
 * applied set. Nothing is live until the draft is published. A model change
 * has no structured form yet: it is handed to the draft's assistant as a
 * request instead (`applied: false`).
 */
export async function applyFixToDraft(input: {
  readonly target: import("@/lib/projects/provisioning").ProvisionedDeploymentTarget;
  readonly userId: string;
  readonly draftId: string;
  readonly fix: Fix;
  readonly source: FixSource;
}): Promise<{
  readonly draftId: string;
  readonly draftName: string;
  readonly threadId: string;
  readonly applied: boolean;
  /** The draft's revision after the change: what undo checks nothing came after. */
  readonly revision: number;
}> {
  const store = await import("@/lib/semantic-draft/draft/store");
  const { claimTurn, ensureDraftThread, releaseTurn, saveEntries } = await import("./threads");
  const draft = await store.loadOrCreateDraft(input.target, input.userId, input.draftId);
  if (draft.archived) throw new FixStagingError("This draft is read-only.", 409);
  const owner = { projectId: input.target.project.id, userId: input.userId };
  const thread = await ensureDraftThread(owner, draft.deploymentDraftId);
  const result = {
    draftId: draft.deploymentDraftId,
    draftName: draft.name,
    threadId: thread.id,
  };
  if (input.fix.target === "model" || input.fix.target === "none")
    return { ...result, applied: false, revision: draft.revision };
  const entry = fixTurn({
    draft,
    entries: [],
    fix: input.fix,
    source: input.source,
    applied: true,
  });
  if (typeof entry === "string") throw new FixStagingError("That's already in this draft.", 422);
  const changes = entry.changes!;
  const claimed = await claimTurn(owner, thread.id);
  if (!claimed)
    throw new FixStagingError(
      "The draft's assistant is replying. Try again when it finishes.",
      409,
    );
  let revision = draft.revision;
  try {
    if (changeSetOf(changes.before, changes.after).rows.length) {
      const { staticGates } = await import("@/lib/semantic-draft/checks/gates");
      const gates = staticGates(changes.after, draft.schema);
      if (!gates.slice(0, 2).every((gate) => gate.ok))
        throw new FixStagingError("This change doesn't fit the draft as it is now.", 422);
      const { prepareDraftContract } = await import("@/lib/contracts");
      const { withEndpointPaths } = await import("@hypequery/onboard-engine/endpoint-paths");
      await store.saveDraftContract(
        owner.projectId,
        withEndpointPaths(prepareDraftContract(changes.after)),
        input.userId,
        draft.deploymentDraftId,
        revision,
      );
      revision += 1;
    }
    if (changes.profileAfter) {
      await store.saveBusinessProfile(
        owner.projectId,
        changes.profileAfter,
        input.userId,
        draft.deploymentDraftId,
        revision,
      );
      revision += 1;
    }
    const applied: TurnChanges = { ...changes, status: "applied", undoTo: draft.contract };
    await saveEntries(
      owner,
      thread.id,
      [...claimed.entries, { ...entry, changes: applied }],
      claimed.claim,
    );
  } catch (error) {
    if (error instanceof store.SemanticDraftConflictError)
      throw new FixStagingError("The draft changed meanwhile. Try again.", 409);
    throw error;
  } finally {
    await releaseTurn(owner, thread.id, claimed.claim).catch(() => undefined);
  }
  return { ...result, applied: true, revision };
}

/**
 * Undo from the toast: puts the draft back as it was before the answer's
 * correction, while nothing has changed in the draft since (`revision`).
 * Later edits are the member's to sort out in the draft itself.
 */
export async function undoFixInDraft(input: {
  readonly target: import("@/lib/projects/provisioning").ProvisionedDeploymentTarget;
  readonly userId: string;
  readonly draftId: string;
  readonly answerId: string;
  readonly revision: number;
}): Promise<void> {
  const store = await import("@/lib/semantic-draft/draft/store");
  const { claimTurn, ensureDraftThread, releaseTurn, saveEntries } = await import("./threads");
  const draft = await store.loadOrCreateDraft(input.target, input.userId, input.draftId);
  if (draft.archived) throw new FixStagingError("This draft is read-only.", 409);
  if (draft.revision !== input.revision)
    throw new FixStagingError("The draft has changed since. Undo it in the draft instead.", 409);
  const owner = { projectId: input.target.project.id, userId: input.userId };
  const thread = await ensureDraftThread(owner, draft.deploymentDraftId);
  const claimed = await claimTurn(owner, thread.id);
  if (!claimed)
    throw new FixStagingError(
      "The draft's assistant is replying. Try again when it finishes.",
      409,
    );
  try {
    const entries = [...claimed.entries];
    let at = entries.length - 1;
    for (; at >= 0; at--) {
      const candidate = entries[at]!;
      if (
        candidate.kind === "turn" &&
        candidate.fix?.answerId === input.answerId &&
        candidate.changes?.status === "applied"
      )
        break;
    }
    const entry = entries[at];
    if (entry?.kind !== "turn" || !entry.changes)
      throw new FixStagingError("There's nothing to undo.", 409);
    const { changes } = entry;
    let revision = draft.revision;
    if (changeSetOf(changes.before, changes.after).rows.length) {
      await store.saveDraftContract(
        owner.projectId,
        changes.undoTo ?? changes.before,
        input.userId,
        draft.deploymentDraftId,
        revision,
      );
      revision += 1;
    }
    if (changes.profileBefore)
      await store.saveBusinessProfile(
        owner.projectId,
        changes.profileBefore,
        input.userId,
        draft.deploymentDraftId,
        revision,
      );
    entries[at] = {
      ...entry,
      changes: { ...changes, status: "rejected" },
      replies: [...entry.replies, "Undone from the answer's explanation."],
    };
    await saveEntries(owner, thread.id, entries, claimed.claim);
  } catch (error) {
    if (error instanceof store.SemanticDraftConflictError)
      throw new FixStagingError("The draft has changed since. Undo it in the draft instead.", 409);
    throw error;
  } finally {
    await releaseTurn(owner, thread.id, claimed.claim).catch(() => undefined);
  }
}
