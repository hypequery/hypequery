import type { DraftDocument } from "@/lib/semantic-draft/documents/document-writes";
import type { AskedQuestion } from "@/lib/chat/questions";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ChatCompaction, ChatTurn, TurnStep } from "@hypequery/embed/internal/ui";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import { db } from "@/db";
import { assistantThreads, deploymentDrafts } from "@/db/schema";
import { assertOpenHistory } from "@/lib/control-plane/member-history";
import { claimIsLive, claimPredicates, retentionCutoff } from "@/lib/chat/thread-claims";
import { threadTitle } from "./thread-groups";
import { blankThreadFeedback, blankThreadsSql } from "@/lib/chat-record/feedback";

/** Published chats one member may keep; the oldest go first past this. */
export const MAX_PUBLISHED_THREADS = 200;
/** Chats the sidebar shows at first, and adds with each "Show more". */
export const THREAD_PAGE_SIZE = 30;

export type ThreadKind = "published" | "draft";
export type { TurnStep };
/**
 * What the member sees of one turn; the model's transcript is kept
 * separately. The shared turn (replies, steps, answer cards, mentions), plus
 * what only the app's assistant chats have.
 */
export type ThreadTurn = ChatTurn & {
  /** A change the assistant offered to make in a draft, from a Published chat. */
  readonly proposal?: string;
  /** Decisions the assistant asked for, answered one at a time in the chat. */
  readonly questions?: readonly AskedQuestion[];
  /** What the turn changed in the draft, or proposed to, for its change-set card. */
  readonly changes?: TurnChanges;
  /** Dashboards the assistant created or changed, for their change cards and Undo. */
  readonly dashboards?: readonly DashboardChange[];
  /** Model documents the turn wrote to, which the chat says with a link to each. */
  readonly documents?: readonly DraftDocument[];
  /** Opened by "Open draft with fix": the flagged answer it fixes, pinned on the turn. */
  readonly fix?: FixOrigin;
  /** The turn record of this turn, for its trace. */
  readonly recordId?: string;
  // `status` and `error` (in-progress, stopped, failed) come with the shared turn.
};

/**
 * One turn's change set. With approval on it is `pending` until the member
 * applies all of it, some rows (`partial`, `rejected` names the rest) or none;
 * with auto-apply it went straight into the draft (`auto`, `applied`).
 */
export type TurnChanges = {
  readonly before: ProtocolDeploymentContractAnyVersion;
  readonly after: ProtocolDeploymentContractAnyVersion;
  readonly status: "pending" | "applied" | "partial" | "rejected";
  readonly auto?: boolean;
  /** Row keys the member rejected. */
  readonly rejected?: readonly string[];
  /** The model has been told the decision. */
  readonly noted?: boolean;
  /**
   * The working copy just before the set was applied: what undo restores. In
   * ask mode `before` also holds earlier proposals that never reached the draft.
   */
  readonly undoTo?: ProtocolDeploymentContractAnyVersion;
  /**
   * A business-profile change in the same set: a glossary fix from a
   * flagged answer gets the same before/after-and-approve as a contract
   * change. Direct edits in Documents keep autosaving and never come here.
   */
  readonly profileBefore?: BusinessProfile;
  readonly profileAfter?: BusinessProfile;
};

/** Where a draft-chat turn came from when a fix opened it: the flagged answer. */
export type FixOrigin = {
  readonly answerId: string;
  readonly recordId: string;
  readonly title?: string;
  /** The diagnosis in a line, e.g. "Glossary missing or ambiguous: …". */
  readonly cause?: string;
};
/** Where older messages were summarized for the model; the member still sees them. */
export type ThreadCompaction = ChatCompaction;
export type ThreadEntry = ThreadTurn | ThreadCompaction;

export type ThreadOwner = { readonly projectId: string; readonly userId: string };

export type ThreadSummary = {
  readonly id: string;
  readonly title: string;
  readonly lastActivityAt: Date;
  /** When the member pinned it; null when not pinned. */
  readonly pinnedAt: Date | null;
  readonly handoffDraft: { readonly id: string; readonly name: string } | null;
};

export type AssistantThread = ThreadSummary & {
  readonly kind: ThreadKind;
  readonly draftId: string | null;
  readonly messages: BetaMessageParam[];
  readonly entries: ThreadEntry[];
  readonly contextTokens: number;
  readonly compactions: number;
  /** A turn is running now; its entry is the last one, `in-progress`. */
  readonly running: boolean;
  /** When the running turn claimed the thread: it names that turn's resumable stream. */
  readonly turnStartedAt: Date | null;
};

const INTERRUPTED = "The assistant stopped before it finished.";

/**
 * A turn left `in-progress` by a run that ended without storing its outcome
 * (the server stopped, or its claim expired) shows as failed, not as running.
 */
function settledEntries(entries: ThreadEntry[], running: boolean): ThreadEntry[] {
  if (running) return entries;
  return entries.map((entry) =>
    entry.kind === "turn" && entry.status === "in-progress"
      ? { ...entry, status: "failed", error: INTERRUPTED }
      : entry,
  );
}

/**
 * The claim is one lock for turns, compactions and change-set decisions, and
 * records no holder. A turn is what holds it when the last entry is a turn in
 * progress: only a running turn stores one (`checkpointTurn`).
 */
const lastInProgress = (entries: readonly ThreadEntry[]) => {
  const last = entries.at(-1);
  return last?.kind === "turn" && last.status === "in-progress";
};

/** The same test in SQL, on the stored entries. */
const lastInProgressSql = sql`(${assistantThreads.turns} -> -1 ->> 'kind' = 'turn' AND ${assistantThreads.turns} -> -1 ->> 'status' = 'in-progress')`;

const ownedBy = (owner: ThreadOwner) =>
  and(eq(assistantThreads.projectId, owner.projectId), eq(assistantThreads.userId, owner.userId));

const claims = claimPredicates(assistantThreads);

/**
 * Used within retention: threads untouched for CHAT_THREAD_RETENTION_MS are gone; opening or
 * replying resets the clock (decision 0014 §5).
 */
const live = claims.recent;

const summaryColumns = {
  id: assistantThreads.id,
  title: assistantThreads.title,
  lastActivityAt: assistantThreads.lastActivityAt,
  pinnedAt: assistantThreads.pinnedAt,
  handoffDraftId: deploymentDrafts.id,
  handoffDraftName: deploymentDrafts.name,
};

type SummaryRow = {
  id: string;
  title: string;
  lastActivityAt: Date;
  pinnedAt: Date | null;
  handoffDraftId: string | null;
  handoffDraftName: string | null;
};
const summaryOf = (row: SummaryRow): ThreadSummary => ({
  id: row.id,
  title: row.title,
  lastActivityAt: row.lastActivityAt,
  pinnedAt: row.pinnedAt,
  handoffDraft:
    row.handoffDraftId && row.handoffDraftName
      ? { id: row.handoffDraftId, name: row.handoffDraftName }
      : null,
});

/** The member's live Published chats: pinned first (latest pin first), then most recently active. */
export async function listPublishedThreads(
  owner: ThreadOwner,
  { limit = THREAD_PAGE_SIZE, now = new Date() }: { limit?: number; now?: Date } = {},
) {
  const take = Math.max(1, Math.min(limit, MAX_PUBLISHED_THREADS));
  const rows = await db
    .select(summaryColumns)
    .from(assistantThreads)
    .leftJoin(deploymentDrafts, eq(deploymentDrafts.id, assistantThreads.handoffDraftId))
    .where(and(ownedBy(owner), eq(assistantThreads.kind, "published"), live(now)))
    .orderBy(
      sql`${assistantThreads.pinnedAt} DESC NULLS LAST`,
      desc(assistantThreads.lastActivityAt),
    )
    // One more than asked, to say whether there are more.
    .limit(take + 1);
  return { threads: rows.slice(0, take).map(summaryOf), hasMore: rows.length > take };
}

export async function createPublishedThread(owner: ThreadOwner, title: string) {
  const [created] = await db
    .insert(assistantThreads)
    .values({ ...owner, kind: "published", title: threadTitle(title) })
    .returning({ id: assistantThreads.id });
  // Past the cap the oldest chats go, so a busy member never hits a wall; pinned chats go last.
  // What their members sent to the team is blanked first, as for a chat deleted by hand.
  const pruned = await db.execute<{ id: string }>(sql`
    SELECT id FROM assistant_thread
    WHERE project_id = ${owner.projectId} AND user_id = ${owner.userId} AND kind = 'published'
    ORDER BY (pinned_at IS NOT NULL) DESC, last_activity_at DESC, id DESC
    OFFSET ${MAX_PUBLISHED_THREADS}
  `);
  const ids = pruned.rows.map((row) => row.id);
  if (ids.length) {
    const list = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    );
    await db.execute(blankThreadsSql(list));
    await db.execute(sql`DELETE FROM assistant_thread WHERE id IN (${list})`);
  }
  return created!.id;
}

/** The member's chat in a draft, created on first use. */
export async function ensureDraftThread(owner: ThreadOwner, draftId: string, now = new Date()) {
  // A chat past retention that the daily cleanup hasn't reached yet starts over.
  await db
    .delete(assistantThreads)
    .where(
      and(
        eq(assistantThreads.draftId, draftId),
        eq(assistantThreads.kind, "draft"),
        ownedBy(owner),
        lt(assistantThreads.lastActivityAt, retentionCutoff(now)),
      ),
    );
  await db
    .insert(assistantThreads)
    .values({ ...owner, kind: "draft", draftId, title: "Draft chat" })
    .onConflictDoNothing();
  const thread = await readDraftThread(owner, draftId, now);
  if (!thread) throw new Error("The draft chat could not be created.");
  return thread;
}

async function readWhere(where: ReturnType<typeof and>, now: Date, touch: boolean) {
  const [row] = await db
    .select({
      ...summaryColumns,
      projectId: assistantThreads.projectId,
      userId: assistantThreads.userId,
      kind: assistantThreads.kind,
      draftId: assistantThreads.draftId,
      messages: assistantThreads.messages,
      entries: assistantThreads.turns,
      contextTokens: assistantThreads.contextTokens,
      compactions: assistantThreads.compactions,
      turnStartedAt: assistantThreads.turnStartedAt,
    })
    .from(assistantThreads)
    .leftJoin(deploymentDrafts, eq(deploymentDrafts.id, assistantThreads.handoffDraftId))
    .where(and(where, live(now)))
    .limit(1);
  if (!row) return null;
  // A chat over data since closed to its member can't be opened, read or continued.
  const messages = row.messages as BetaMessageParam[];
  await assertOpenHistory(
    row,
    [messages, row.entries],
    row.compactions > 0 ? JSON.stringify(messages[0]?.content ?? "") : "",
  );
  // Opening a chat keeps it: retention counts from the last time it was used.
  if (touch)
    await db
      .update(assistantThreads)
      .set({ lastActivityAt: now })
      .where(eq(assistantThreads.id, row.id));
  // A compaction or a decision holds the claim too; only a turn in progress is "running".
  const running =
    claimIsLive(row.turnStartedAt, now) && lastInProgress(row.entries as ThreadEntry[]);
  return {
    ...summaryOf(row),
    lastActivityAt: touch ? now : row.lastActivityAt,
    kind: row.kind,
    draftId: row.draftId,
    messages,
    entries: settledEntries(row.entries as ThreadEntry[], running),
    contextTokens: row.contextTokens,
    compactions: row.compactions,
    running,
    turnStartedAt: running ? row.turnStartedAt : null,
  } satisfies AssistantThread;
}

export function readThread(owner: ThreadOwner, threadId: string, now = new Date(), touch = true) {
  return readWhere(and(eq(assistantThreads.id, threadId), ownedBy(owner)), now, touch);
}

export function readDraftThread(owner: ThreadOwner, draftId: string, now = new Date()) {
  return readWhere(
    and(eq(assistantThreads.draftId, draftId), eq(assistantThreads.kind, "draft"), ownedBy(owner)),
    now,
    true,
  );
}

/**
 * Claims a live thread for one turn or compaction, returning the transcript
 * the claim holds, or null when one is already running (or the thread is
 * gone). Build on what this returns, not on an earlier read: a turn that
 * finished in between would otherwise be overwritten. Released by
 * `finishTurn`, `saveCompaction` or `releaseTurn`; an abandoned claim expires
 * after ten minutes.
 */
export async function claimTurn(
  owner: ThreadOwner,
  threadId: string,
  now = new Date(),
): Promise<
  | (Pick<AssistantThread, "messages" | "entries" | "contextTokens" | "compactions"> & {
      /** Identifies this claim; writes under it fail once it expired and another took over. */
      readonly claim: Date;
    })
  | null
> {
  const [claimed] = await db
    .update(assistantThreads)
    .set({ turnStartedAt: now })
    .where(and(eq(assistantThreads.id, threadId), ownedBy(owner), live(now), claims.claimable(now)))
    .returning({
      messages: assistantThreads.messages,
      entries: assistantThreads.turns,
      contextTokens: assistantThreads.contextTokens,
      compactions: assistantThreads.compactions,
    });
  return claimed
    ? {
        messages: claimed.messages as BetaMessageParam[],
        // An earlier run that never stored its outcome left its turn in progress.
        entries: settledEntries(claimed.entries as ThreadEntry[], false),
        contextTokens: claimed.contextTokens,
        compactions: claimed.compactions,
        claim: now,
      }
    : null;
}

/** A write under a claim that expired and was taken over; nothing was written. */
export class ClaimLostError extends Error {
  constructor() {
    super("This chat changed while the assistant was working. Reload it and try again.");
  }
}

/** Rows written under `claim` only: a claim that expired can no longer overwrite newer work. */
const claimed = (owner: ThreadOwner, threadId: string, claim: Date) =>
  and(eq(assistantThreads.id, threadId), ownedBy(owner), claims.heldBy(claim));

/** Writes `set` under `claim`, or throws ClaimLostError when the claim is gone and nothing was. */
async function writeUnderClaim(
  owner: ThreadOwner,
  threadId: string,
  claim: Date,
  set: PgUpdateSetSource<typeof assistantThreads>,
) {
  const rows = await db
    .update(assistantThreads)
    .set(set)
    .where(claimed(owner, threadId, claim))
    .returning({ id: assistantThreads.id });
  if (rows.length === 0) throw new ClaimLostError();
}

export async function releaseTurn(owner: ThreadOwner, threadId: string, claim: Date) {
  await db
    .update(assistantThreads)
    .set({ turnStartedAt: null })
    .where(claimed(owner, threadId, claim));
}

/**
 * Stores a turn as it runs, keeping the claim: the transcript so far (whole
 * tool rounds only, so it can be replayed) and the member's view with the
 * turn `in-progress`. A reload then shows it, and a run that dies keeps it.
 */
export async function checkpointTurn(
  owner: ThreadOwner,
  threadId: string,
  turn: { readonly messages: BetaMessageParam[]; readonly entries: readonly ThreadEntry[] },
  claim: Date,
) {
  await writeUnderClaim(owner, threadId, claim, {
    messages: turn.messages,
    turns: [...turn.entries],
    lastActivityAt: new Date(),
  });
}

/** Whether the turn still holds its claim; Stop releases it from another request. */
export async function holdsClaim(owner: ThreadOwner, threadId: string, claim: Date) {
  const rows = await db
    .select({ id: assistantThreads.id })
    .from(assistantThreads)
    .where(claimed(owner, threadId, claim))
    .limit(1);
  return rows.length > 0;
}

/**
 * Stops the running turn: marks it stopped, keeping what it stored so far,
 * and releases the claim. The run notices the lost claim and ends; its later
 * writes fail. False when no turn is running: a compaction or a change-set
 * decision holding the claim is left alone. One statement, so a checkpoint
 * landing meanwhile is either kept (and stopped) or refused, never overwritten.
 */
export async function stopTurn(owner: ThreadOwner, threadId: string, now = new Date()) {
  const rows = await db
    .update(assistantThreads)
    .set({
      turns: sql`jsonb_set(${assistantThreads.turns}, '{-1,status}', '"stopped"')`,
      turnStartedAt: null,
      lastActivityAt: now,
    })
    .where(
      and(
        eq(assistantThreads.id, threadId),
        ownedBy(owner),
        live(now),
        claims.running(now),
        lastInProgressSql,
      ),
    )
    .returning({ id: assistantThreads.id });
  return rows.length > 0;
}

/**
 * Stores a finished turn: the model's new transcript and everything the
 * member sees, the new turn last. The caller holds the claim, so the entries
 * it read are current.
 */
export async function finishTurn(
  owner: ThreadOwner,
  threadId: string,
  turn: {
    readonly messages: BetaMessageParam[];
    readonly entries: readonly ThreadEntry[];
    readonly contextTokens: number;
  },
  claim: Date,
) {
  await writeUnderClaim(owner, threadId, claim, {
    messages: turn.messages,
    turns: [...turn.entries],
    contextTokens: turn.contextTokens,
    turnStartedAt: null,
    lastActivityAt: new Date(),
  });
}

/**
 * Replaces the transcript with its summary; the member's view only gains a
 * marker. The claim stays: a turn continues after an automatic compaction.
 */
export async function saveCompaction(
  owner: ThreadOwner,
  threadId: string,
  compaction: {
    readonly messages: BetaMessageParam[];
    readonly entry: ThreadCompaction;
    readonly contextTokens: number;
    /**
     * The member's view with the marker in place, from a turn that stored
     * itself in progress first: its entry stays last. Without it, the marker
     * is appended.
     */
    readonly entries?: readonly ThreadEntry[];
  },
  claim: Date,
) {
  await writeUnderClaim(owner, threadId, claim, {
    messages: compaction.messages,
    turns: compaction.entries
      ? [...compaction.entries]
      : sql`${assistantThreads.turns} || ${JSON.stringify([compaction.entry])}::jsonb`,
    contextTokens: compaction.contextTokens,
    compactions: sql`${assistantThreads.compactions} + 1`,
    lastActivityAt: new Date(),
  });
}

/** Records a decision on a change set; the caller holds the claim and releases it. */
export async function saveEntries(
  owner: ThreadOwner,
  threadId: string,
  entries: readonly ThreadEntry[],
  claim: Date,
) {
  await writeUnderClaim(owner, threadId, claim, {
    turns: [...entries],
    lastActivityAt: new Date(),
  });
}

/**
 * Pins a live Published chat to the top of the member's list, or unpins it.
 * Pinning doesn't count as activity, so it doesn't move the chat's 90 days.
 */
export async function pinThread(
  owner: ThreadOwner,
  threadId: string,
  pinned: boolean,
  now = new Date(),
) {
  const updated = await db
    .update(assistantThreads)
    .set({ pinnedAt: pinned ? now : null })
    .where(
      and(
        eq(assistantThreads.id, threadId),
        ownedBy(owner),
        eq(assistantThreads.kind, "published"),
        live(now),
      ),
    )
    .returning({ id: assistantThreads.id });
  return updated.length > 0;
}

export async function renameThread(
  owner: ThreadOwner,
  threadId: string,
  title: string,
  now = new Date(),
) {
  const renamed = await db
    .update(assistantThreads)
    .set({ title: threadTitle(title) })
    .where(
      and(
        eq(assistantThreads.id, threadId),
        ownedBy(owner),
        eq(assistantThreads.kind, "published"),
        live(now),
      ),
    )
    .returning({ id: assistantThreads.id });
  return renamed.length > 0;
}

/**
 * Tags a live Published chat with the draft it handed a change to, if that
 * draft is in its project. A chat past retention stays gone: tagging it
 * would reset its clock.
 */
export async function linkHandoffDraft(
  owner: ThreadOwner,
  threadId: string,
  draftId: string,
  now = new Date(),
) {
  const linked = await db.execute<{ id: string }>(sql`
    UPDATE assistant_thread SET handoff_draft_id = ${draftId}, last_activity_at = now()
    WHERE id = ${threadId} AND project_id = ${owner.projectId} AND user_id = ${owner.userId}
      AND kind = 'published'
      AND last_activity_at > ${retentionCutoff(now)}
      AND EXISTS (SELECT 1 FROM deployment_draft WHERE id = ${draftId} AND project_id = ${owner.projectId})
    RETURNING id
  `);
  return linked.rows.length > 0;
}

export async function deleteThread(owner: ThreadOwner, threadId: string, now = new Date()) {
  // Its corrections keep their status and summary; what the member wrote goes. Only
  // the owner's own live thread qualifies, as for the delete below.
  const [owned] = await db
    .select({ id: assistantThreads.id })
    .from(assistantThreads)
    .where(and(eq(assistantThreads.id, threadId), ownedBy(owner), live(now)))
    .limit(1);
  if (owned) await blankThreadFeedback(threadId);
  const deleted = await db
    .delete(assistantThreads)
    // One past retention is already gone to its member; the daily cleanup removes it.
    .where(and(eq(assistantThreads.id, threadId), ownedBy(owner), live(now)))
    .returning({ id: assistantThreads.id });
  return deleted.length > 0;
}
