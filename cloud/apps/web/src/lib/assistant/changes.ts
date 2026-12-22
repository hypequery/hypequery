import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { applyChange, changeSetOf } from "@/lib/semantic-draft/review/change-set";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import type { ThreadEntry, ThreadTurn, TurnChanges } from "./threads";

type Contract = ProtocolDeploymentContractAnyVersion;

/** Whether the assistant's edits wait for the member (`ask`) or go straight into the draft. */
export type ApprovalMode = "ask" | "auto";

/** A turn whose staged change set still waits for the member's decision. */
export const isPending = (entry: ThreadEntry): entry is ThreadTurn & { changes: TurnChanges } =>
  entry.kind === "turn" && entry.changes?.status === "pending";

/**
 * Applies the chosen rows of a proposal to the working copy. `skip` names row
 * keys the member rejected. Returns why not when a row no longer fits, or
 * when the item it changes was edited since the proposal was made (in the
 * Data Model, or by an earlier proposal still waiting), so applying never
 * overwrites a newer edit.
 */
export function applyProposal(
  current: Contract,
  changes: Pick<TurnChanges, "before" | "after">,
  skip: ReadonlySet<string> = new Set(),
): Contract | string {
  const edited = new Set(changeSetOf(changes.before, current).rows.map((row) => row.key));
  let next = current;
  for (const row of changeSetOf(changes.before, changes.after).rows) {
    if (skip.has(row.key)) continue;
    if (edited.has(row.key))
      return `"${row.title}" changed since the assistant proposed this. Ask it to propose the change again.`;
    const applied = applyChange(next, changes.after, row);
    if (typeof applied === "string") return applied;
    next = applied;
  }
  return next;
}

/**
 * Whether the chosen rows of a proposal are already in the working copy, as
 * proposed: a decision whose draft write landed but whose record on the chat
 * didn't. The draft is the source of truth, so the set counts as applied.
 */
export function proposalApplied(
  current: Contract,
  changes: Pick<TurnChanges, "before" | "after">,
  skip: ReadonlySet<string> = new Set(),
) {
  const chosen = changeSetOf(changes.before, changes.after).rows.filter(
    (row) => !skip.has(row.key),
  );
  const differing = new Set(changeSetOf(current, changes.after).rows.map((row) => row.key));
  return chosen.length > 0 && chosen.every((row) => !differing.has(row.key));
}

/**
 * A turn's change set as it starts: with approval on (`ask`) it waits for
 * the member, `pending`; with auto-apply it is already in the draft.
 */
export const turnChanges = (
  before: Contract,
  after: Contract,
  approval: ApprovalMode,
): TurnChanges =>
  approval === "ask"
    ? { before, after, status: "pending" }
    : { before, after, status: "applied", auto: true };

/** What the member decided on a pending change set. */
export type ChangeDecision =
  | { readonly action: "reject" }
  | {
      readonly action: "apply";
      /** The proposal as applied: the assistant's, or as the member edited it inline. */
      readonly after: Contract;
      /** Row keys the member left out. */
      readonly rejected: readonly string[];
      /** The working copy just before applying, for undo; absent when it wasn't seen. */
      readonly undoTo?: Contract;
    };

/**
 * A change set's one lifecycle step: `pending` becomes `applied` (every row),
 * `partial` (some rows; `rejected` names the rest) or `rejected` (none, the
 * assistant's proposal kept as it was). Anything else is refused: a set that
 * was decided already or went straight into the draft (`auto`), or applying
 * with every row left out. Rows the proposal doesn't have are ignored.
 */
export function decideChanges(
  changes: TurnChanges,
  decision: ChangeDecision,
):
  | { readonly ok: true; readonly changes: TurnChanges }
  | { readonly ok: false; readonly status: 400 | 409; readonly error: string } {
  if (changes.status !== "pending" || changes.auto)
    return { ok: false, status: 409, error: "This change set was already decided." };
  if (decision.action === "reject") {
    const decided: TurnChanges = { ...changes, status: "rejected" };
    delete (decided as { rejected?: unknown }).rejected;
    delete (decided as { undoTo?: unknown }).undoTo;
    return { ok: true, changes: decided };
  }
  const rows = changeSetOf(changes.before, decision.after).rows;
  const asked = new Set(decision.rejected);
  // A profile change is one more row, keyed PROFILE_ROW.
  const keys = [...rows.map((row) => row.key), ...(hasProfileChange(changes) ? [PROFILE_ROW] : [])];
  const rejected = keys.filter((key) => asked.has(key));
  // Applying none of the rows is a rejection, which the member chooses as one.
  if (rejected.length === keys.length)
    return { ok: false, status: 400, error: "Choose at least one change to apply." };
  const decided: TurnChanges = {
    before: changes.before,
    after: decision.after,
    status: rejected.length ? "partial" : "applied",
    ...(rejected.length ? { rejected } : {}),
    ...(decision.undoTo ? { undoTo: decision.undoTo } : {}),
    ...(changes.profileBefore ? { profileBefore: changes.profileBefore } : {}),
    ...(changes.profileAfter ? { profileAfter: changes.profileAfter } : {}),
  };
  return { ok: true, changes: decided };
}

/** The row key of a change set's business-profile change. */
export const PROFILE_ROW = "profile:glossary";

export const hasProfileChange = (changes: Pick<TurnChanges, "profileAfter">) =>
  changes.profileAfter !== undefined;

const termKey = (term: string) => term.trim().toLocaleLowerCase();

/**
 * A set's profile change applied to the profile as it is now: the glossary
 * entries the change adds or changes are upserted by term, so Documents edits
 * made meanwhile stay. Only the glossary moves through change sets.
 */
export function profileApplied(
  current: BusinessProfile,
  changes: Pick<TurnChanges, "profileBefore" | "profileAfter">,
): BusinessProfile {
  const after = changes.profileAfter;
  if (!after) return current;
  const before = new Map(
    (changes.profileBefore?.glossary ?? []).map((entry) => [termKey(entry.term), entry.meaning]),
  );
  const changed = (after.glossary ?? []).filter(
    (entry) => before.get(termKey(entry.term)) !== entry.meaning,
  );
  if (!changed.length) return current;
  const byTerm = new Map(changed.map((entry) => [termKey(entry.term), entry]));
  const kept = (current.glossary ?? []).map((entry) => byTerm.get(termKey(entry.term)) ?? entry);
  const added = changed.filter(
    (entry) => !(current.glossary ?? []).some((old) => termKey(old.term) === termKey(entry.term)),
  );
  return { ...current, glossary: [...kept, ...added] };
}

/** The glossary lines a profile change adds or changes, for its card. */
export function profileChangeLines(changes: Pick<TurnChanges, "profileBefore" | "profileAfter">) {
  const before = new Map(
    (changes.profileBefore?.glossary ?? []).map((entry) => [termKey(entry.term), entry.meaning]),
  );
  return (changes.profileAfter?.glossary ?? [])
    .filter((entry) => before.get(termKey(entry.term)) !== entry.meaning)
    .map((entry) => ({
      term: entry.term,
      meaning: entry.meaning,
      added: !before.has(termKey(entry.term)),
    }));
}

/**
 * The draft as the assistant should see it in "ask" mode: the working copy
 * with every still-pending proposal on top, in order, so a follow-up turn
 * builds on what it proposed before. A proposal that no longer fits is left
 * out rather than failing the turn.
 *
 * A turn that failed or was stopped keeps the proposal it staged, pending and
 * appliable, and it counts here too, on purpose: the transcript the next turn
 * reads keeps that turn's tool rounds up to its last checkpoint, staging
 * included, so the assistant takes the proposal as made.
 */
export function stagedContract(draft: Contract, entries: readonly ThreadEntry[]): Contract {
  let staged = draft;
  for (const entry of entries) {
    if (!isPending(entry)) continue;
    const applied = applyProposal(staged, entry.changes);
    if (typeof applied !== "string") staged = applied;
  }
  return staged;
}

/**
 * What the member decided since the model last heard, as a note on their next
 * message, so the assistant doesn't assume rejected edits exist. Marks those
 * decisions as told.
 */
export function decisionNote(entries: readonly ThreadEntry[]): {
  note: string | null;
  entries: ThreadEntry[];
} {
  const lines: string[] = [];
  const updated = entries.map((entry) => {
    if (entry.kind !== "turn" || !entry.changes || entry.changes.auto) return entry;
    const { status, noted, rejected = [] } = entry.changes;
    if (noted || status === "pending") return entry;
    const rows = changeSetOf(entry.changes.before, entry.changes.after).rows;
    const skipped = new Set(rejected);
    const titles = (keep: boolean) =>
      rows
        .filter((row) => skipped.has(row.key) !== keep)
        .map((row) => `${row.dataset}.${row.title}`);
    // A rejected set names no rows in `rejected`: every row was left out.
    if (status === "rejected")
      lines.push(
        `rejected your proposed changes (${rows.map((row) => `${row.dataset}.${row.title}`).join(", ")})`,
      );
    else if (status === "partial")
      lines.push(`applied ${titles(true).join(", ")} and rejected ${titles(false).join(", ")}`);
    else lines.push(`applied your proposed changes (${titles(true).join(", ")})`);
    return { ...entry, changes: { ...entry.changes, noted: true } };
  });
  return {
    note: lines.length ? `[Since your last reply the user ${lines.join("; then ")}.]` : null,
    entries: updated,
  };
}

/** Decided change sets that keep their contracts, newest first; older cards drop away. */
export const KEPT_CHANGE_SETS = 20;

/**
 * Bounds what a thread stores: every turn keeps two contracts for its card, so
 * only the newest decided change sets keep theirs. Pending proposals always
 * stay, since later turns build on them.
 */
export function pruneChangeSets(entries: readonly ThreadEntry[], keep = KEPT_CHANGE_SETS) {
  let kept = 0;
  return [...entries]
    .reverse()
    .map((entry) => {
      if (entry.kind !== "turn" || !entry.changes || entry.changes.status === "pending")
        return entry;
      if (kept++ < keep) return entry;
      const rest = { ...entry };
      delete rest.changes;
      return rest;
    })
    .reverse();
}
