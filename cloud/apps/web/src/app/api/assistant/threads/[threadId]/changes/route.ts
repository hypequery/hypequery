import { prepareDraftContract } from "@/lib/contracts";
import { z } from "zod";
import {
  applyProposal,
  decideChanges,
  hasProfileChange,
  PROFILE_ROW,
  profileApplied,
  proposalApplied,
} from "@/lib/assistant/changes";
import { readJson } from "@/lib/http/bounded-body";
import { changeSetOf } from "@/lib/semantic-draft/review/change-set";
import { threadView } from "@/lib/assistant/mode";
import {
  ClaimLostError,
  claimTurn,
  readThread,
  releaseTurn,
  saveEntries,
} from "@/lib/assistant/threads";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import {
  SemanticDraftConflictError,
  loadOrCreateDraft,
  readManagedBy,
  saveBusinessProfile,
  saveDraftContract,
} from "@/lib/semantic-draft/draft/store";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ threadId: string }> };

const decisionSchema = z
  .object({
    /** Position of the turn in the chat. */
    entry: z.number().int().min(0),
    action: z.enum(["apply", "reject"]),
    /** Row keys the member rejected when applying the rest. */
    reject: z.array(z.string().max(300)).max(500).default([]),
    /**
     * The proposal as the member edited it before applying (an inline measure
     * edit). It is checked like any edit of their own draft (gates 1–2).
     */
    after: z
      .object({ datasets: z.array(z.object({ name: z.string() }).passthrough()) })
      .passthrough()
      .optional(),
  })
  .strict();

/**
 * Decides one proposed change set in a draft chat: applies all of it, applies
 * it minus the rejected rows, or rejects it (`decideChanges`). Applying writes
 * the working copy through the same checks and revision guard as the Data
 * Model, then records the decision on the turn; the assistant hears it with
 * the next message. The draft is written first and is the source of truth: if
 * recording then fails, the set still shows pending, and applying it again
 * finds its rows in the draft and only records the decision.
 */
export async function POST(request: Request, { params }: Params) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  const id = z
    .string()
    .uuid()
    .safeParse((await params).threadId);
  const body = decisionSchema.safeParse(await readJson(request));
  if (!id.success) return json({ error: "Chat not found." }, 404);
  if (!body.success) return json({ error: "Choose a change set and what to do with it." }, 400);
  const owner = { projectId: auth.target.project.id, userId: auth.userId };

  try {
    if ((await readManagedBy(owner.projectId)) === "code")
      return json(
        { error: "This project is managed by code deploys. The AI draft is read-only." },
        409,
      );
  } catch (error) {
    return draftErrorResponse(error, "apply the changes");
  }
  const thread = await readThread(owner, id.data, new Date(), false);
  if (thread?.kind !== "draft" || !thread.draftId) return json({ error: "Chat not found." }, 404);
  const claimed = await claimTurn(owner, thread.id);
  if (!claimed) return json({ error: "Wait for the assistant to finish replying." }, 409);
  try {
    const entries = [...claimed.entries];
    const entry = entries[body.data.entry];
    const changes = entry?.kind === "turn" ? entry.changes : undefined;
    if (entry?.kind !== "turn" || !changes)
      return json({ error: "This change set was already decided." }, 409);
    const applying = body.data.action === "apply";
    // Inline edits only matter when applying; a rejected set keeps the assistant's proposal.
    const proposal = {
      before: changes.before,
      after: (body.data.after as typeof changes.after | undefined) ?? changes.after,
    };
    const draft = applying
      ? await loadOrCreateDraft(auth.target, auth.userId, thread.draftId)
      : null;
    if (draft?.archived) return json({ error: "This draft is read-only." }, 409);
    const skip = new Set(body.data.reject);
    // Applied before, but the decision wasn't recorded: only the record is written now. What
    // undo restores isn't known any more, so undo falls back to the proposal's starting point.
    const already = draft !== null && proposalApplied(draft.contract, proposal, skip);
    const decided = decideChanges(
      changes,
      applying
        ? {
            action: "apply",
            after: proposal.after,
            rejected: body.data.reject,
            ...(already ? {} : { undoTo: draft!.contract }),
          }
        : { action: "reject" },
    );
    if (!decided.ok) return json({ error: decided.error }, decided.status);
    // A profile change in the set (a glossary fix) applies through the same decision.
    const contractRows = changeSetOf(proposal.before, proposal.after).rows.filter(
      (row) => !skip.has(row.key),
    );
    let revision = draft?.revision ?? 0;
    if (draft && !already && contractRows.length) {
      const next = applyProposal(draft.contract, proposal, skip);
      if (typeof next === "string") return json({ error: next }, 409);
      // Onboarding holds block publishing, not editing: a held measure must stay fixable here.
      const gates = staticGates(next, draft.schema);
      if (!gates.slice(0, 2).every((gate) => gate.ok))
        return json(
          { error: "These changes don't fit the draft as it is now.", gates: gates.slice(0, 2) },
          422,
        );
      await saveDraftContract(
        owner.projectId,
        withEndpointPaths(prepareDraftContract(next)),
        auth.userId,
        thread.draftId,
        draft.revision,
      );
      revision += 1;
    }
    if (draft && hasProfileChange(changes) && !skip.has(PROFILE_ROW)) {
      const profile = profileApplied(draft.businessProfile, changes);
      if (profile !== draft.businessProfile)
        await saveBusinessProfile(owner.projectId, profile, auth.userId, thread.draftId, revision);
    }
    entries[body.data.entry] = { ...entry, changes: decided.changes };
    await saveEntries(owner, thread.id, entries, claimed.claim);
  } catch (error) {
    if (error instanceof SemanticDraftConflictError)
      return json({ error: "The draft changed meanwhile. Try again." }, 409);
    if (error instanceof ClaimLostError) return json({ error: error.message }, 409);
    return draftErrorResponse(error, "apply the changes");
  } finally {
    await releaseTurn(owner, thread.id, claimed.claim);
  }
  const updated = await readThread(owner, thread.id, new Date(), false);
  return updated ? json({ thread: threadView(updated) }) : json({ error: "Chat not found." }, 404);
}
