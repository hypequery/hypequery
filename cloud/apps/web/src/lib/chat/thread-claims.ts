import { eq, gt, isNull, lt, or } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import { retentionCutoff } from "@/lib/retention/cutoff";
import { TURN_CLAIM_MS } from "./turn-limits";

/**
 * The turn claim and retention rules every stored chat shares: the app's
 * assistant threads and the embedded chat's. Only the time tests live here;
 * each store keeps its own owner predicates and adds them at every call.
 */

/** Claims taken before this are abandoned (TURN_CLAIM_MS). */
export const claimCutoff = (now: Date) => new Date(now.getTime() - TURN_CLAIM_MS);

/** Threads of this project last used before this are gone: its organisation's chat period, as SQL. */
export const threadCutoff = (projectId: string, now: Date) =>
  retentionCutoff(projectId, "chats", now);

/** Whether a claim taken at `startedAt` still holds the thread. */
export const claimIsLive = (startedAt: Date | null, now: Date) =>
  startedAt !== null && startedAt.getTime() > claimCutoff(now).getTime();

/** The same rules as SQL conditions on a thread table's claim and activity columns. */
export function claimPredicates(table: {
  readonly turnStartedAt: PgColumn;
  readonly lastActivityAt: PgColumn;
}) {
  return {
    /** No turn holds the thread, or the one that did abandoned it. */
    claimable: (now: Date) =>
      or(isNull(table.turnStartedAt), lt(table.turnStartedAt, claimCutoff(now))),
    /** A turn holds the thread now. */
    running: (now: Date) => gt(table.turnStartedAt, claimCutoff(now)),
    /** The turn that claimed the thread at `claim` still holds it. */
    heldBy: (claim: Date) => eq(table.turnStartedAt, claim),
    /** Used within the project's retention. */
    recent: (projectId: string, now: Date) =>
      gt(table.lastActivityAt, threadCutoff(projectId, now)),
  };
}
