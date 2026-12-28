import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { embedThreadMessages, embedThreads } from "@/db/schema";
import type { AnalysisOwner } from "@/lib/analyses/store";
import { claimIsLive, claimPredicates, threadCutoff } from "@/lib/chat/thread-claims";
import { readProjectRetentionDays } from "@/lib/retention/store";
import type { ThreadOwner } from "./thread-access";

/** A thread is full past this many stored messages; long threads cost more every turn. */
export const MAX_THREAD_MESSAGES = 400;
/** Live threads one end user may keep. */
export const MAX_THREADS_PER_OWNER = 500;

export type StoredTurn = {
  readonly role: "user" | "assistant";
  readonly content: BetaMessageParam["content"];
  readonly fromEndUser: boolean;
};

const ownedBy = (owner: AnalysisOwner) =>
  and(
    eq(embedThreads.projectId, owner.projectId),
    eq(embedThreads.tenantKey, owner.tenantKey),
    eq(embedThreads.ownerSubject, owner.subject),
  );

/**
 * The end user's threads written under this token's access. A thread
 * from before access keys existed has none and is bound by its next turn
 * (`claimTurn`).
 */
const threadOf = (owner: ThreadOwner) =>
  and(
    ownedBy(owner),
    or(eq(embedThreads.accessKey, owner.accessKey), isNull(embedThreads.accessKey)),
  );

const claims = claimPredicates(embedThreads);

/** Not deleted, and used within retention: untouched threads are gone (decision 0015 §9). */
const live = (owner: { readonly projectId: string }, now: Date) =>
  and(isNull(embedThreads.deletedAt), claims.recent(owner.projectId, now));

export async function createThread(owner: ThreadOwner, title: string) {
  const [created] = await db
    .insert(embedThreads)
    .values({
      projectId: owner.projectId,
      tenantKey: owner.tenantKey,
      ownerSubject: owner.subject,
      accessKey: owner.accessKey,
      title,
    })
    .returning({
      id: embedThreads.id,
      title: embedThreads.title,
      messageCount: embedThreads.messageCount,
      lastActivityAt: embedThreads.lastActivityAt,
    });
  return created!;
}

/** The end user's live threads, most recently active first. */
export async function listThreads(owner: ThreadOwner, now = new Date()) {
  return db
    .select({
      id: embedThreads.id,
      title: embedThreads.title,
      lastActivityAt: embedThreads.lastActivityAt,
    })
    .from(embedThreads)
    .where(and(threadOf(owner), live(owner, now)))
    .orderBy(desc(embedThreads.lastActivityAt))
    .limit(100);
}

/** How many days the project's organisation keeps an unused thread. */
export const threadRetentionDays = (projectId: string) =>
  readProjectRetentionDays(projectId, "chats");

/** A live thread with its turns in order, if the end user owns it. */
export async function readThread(owner: ThreadOwner, threadId: string, now = new Date()) {
  const [row] = await db
    .select({
      id: embedThreads.id,
      title: embedThreads.title,
      messageCount: embedThreads.messageCount,
      lastActivityAt: embedThreads.lastActivityAt,
      turnStartedAt: embedThreads.turnStartedAt,
    })
    .from(embedThreads)
    .where(and(eq(embedThreads.id, threadId), threadOf(owner), live(owner, now)))
    .limit(1);
  if (!row) return null;
  const { turnStartedAt, ...thread } = row;
  // A turn is running now: what it stored so far is in `messages`, and more is coming.
  const running = claimIsLive(turnStartedAt, now);
  const messages = await db
    .select({
      seq: embedThreadMessages.seq,
      role: embedThreadMessages.role,
      content: embedThreadMessages.content,
    })
    .from(embedThreadMessages)
    .where(eq(embedThreadMessages.threadId, threadId))
    .orderBy(asc(embedThreadMessages.seq));
  // The running turn's claim time names its resumable stream.
  return { ...thread, running, turnStartedAt: running ? turnStartedAt : null, messages };
}

/**
 * Appends a turn's messages (the end user's message, then every assistant and
 * tool-result message it produced) if nothing else was appended since
 * `expectedCount`, in one statement. Returns false when another turn won.
 * With `claim`, only while that turn still holds the thread (Stop releases
 * it); `release: false` keeps the claim, to store a turn as it runs.
 */
export async function appendTurn(
  owner: ThreadOwner,
  threadId: string,
  expectedCount: number,
  turns: readonly StoredTurn[],
  options: { readonly claim?: Date; readonly release?: boolean } = {},
): Promise<boolean> {
  const { claim, release = true } = options;
  const cutoff = threadCutoff(owner.projectId, new Date());
  if (turns.length === 0) return true;
  const rows = sql.join(
    turns.map(
      (turn, index) =>
        sql`(${expectedCount + index}::int, ${turn.role}::text, ${JSON.stringify(turn.content)}::jsonb, ${turn.fromEndUser}::boolean)`,
    ),
    sql`, `,
  );
  const result = await db.execute<{ id: string }>(sql`
    WITH advanced AS (
      UPDATE embed_thread
      SET message_count = message_count + ${turns.length}, last_activity_at = now()
        ${release ? sql`, turn_started_at = NULL` : sql``}
      WHERE id = ${threadId} AND project_id = ${owner.projectId}
        AND tenant_key = ${owner.tenantKey} AND owner_subject = ${owner.subject}
        AND access_key = ${owner.accessKey}
        AND message_count = ${expectedCount} AND deleted_at IS NULL
        ${claim ? sql`AND turn_started_at = ${claim}` : sql``}
        AND last_activity_at > ${cutoff}
      RETURNING id
    ), appended AS (
      INSERT INTO embed_thread_message (thread_id, seq, role, content_json, from_end_user)
      SELECT advanced.id, turn.seq, turn.role, turn.content, turn.from_end_user
      FROM advanced CROSS JOIN (VALUES ${rows}) AS turn (seq, role, content, from_end_user)
    )
    SELECT id FROM advanced
  `);
  return result.rows.length === 1;
}

export async function countLiveThreads(owner: AnalysisOwner, now = new Date()) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(embedThreads)
    .where(and(ownedBy(owner), live(owner, now)));
  return Number(row?.count ?? 0);
}

/**
 * Claims a live thread for one turn, returning the message count the turn
 * builds on, or null when another turn is already running (or the thread is
 * gone). Released by `appendTurn` or `releaseTurn`; an abandoned claim
 * expires after ten minutes.
 */
export async function claimTurn(owner: ThreadOwner, threadId: string, now = new Date()) {
  const [claimed] = await db
    .update(embedThreads)
    // A thread from before access keys is bound to the first access that continues it.
    .set({ turnStartedAt: now, accessKey: owner.accessKey })
    .where(
      and(eq(embedThreads.id, threadId), threadOf(owner), live(owner, now), claims.claimable(now)),
    )
    .returning({ messageCount: embedThreads.messageCount });
  return claimed ? claimed.messageCount : null;
}

/** Frees the thread a turn claimed at `claim`; a run releases only its own claim, never a newer turn's. */
export async function releaseTurn(owner: AnalysisOwner, threadId: string, claim: Date) {
  await db
    .update(embedThreads)
    .set({ turnStartedAt: null })
    .where(and(eq(embedThreads.id, threadId), ownedBy(owner), claims.heldBy(claim)));
}

/**
 * Whether the turn that claimed the thread at `claim` still holds it: Stop
 * releases it, and deleting the thread ends it too.
 */
export async function holdsClaim(owner: AnalysisOwner, threadId: string, claim: Date) {
  const rows = await db
    .select({ id: embedThreads.id })
    .from(embedThreads)
    .where(
      and(
        eq(embedThreads.id, threadId),
        ownedBy(owner),
        claims.heldBy(claim),
        isNull(embedThreads.deletedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Stops the turn running in a thread: releases its claim, keeping what it
 * stored so far. The run notices and ends; its later writes fail. False when
 * no turn is running.
 */
export async function stopTurn(owner: ThreadOwner, threadId: string, now = new Date()) {
  const rows = await db
    .update(embedThreads)
    .set({ turnStartedAt: null, lastActivityAt: now })
    .where(
      and(eq(embedThreads.id, threadId), threadOf(owner), live(owner, now), claims.running(now)),
    )
    .returning({ id: embedThreads.id });
  return rows.length > 0;
}

/**
 * Hides the thread from its end user; retention removes it a day later
 * (see `deletedAt`). A reply running in it stops: its claim goes with the thread.
 */
export async function deleteThread(owner: ThreadOwner, threadId: string) {
  const deleted = await db
    .update(embedThreads)
    .set({ deletedAt: new Date(), turnStartedAt: null })
    .where(and(eq(embedThreads.id, threadId), threadOf(owner), isNull(embedThreads.deletedAt)))
    .returning({ id: embedThreads.id });
  return deleted.length > 0;
}
