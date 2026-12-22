import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";

import { db } from "@/db";
import { projectActivationEvents, projects } from "@/db/schema";
import {
  activationSummary,
  type ActivationMilestone,
  type ActivationSource,
  type ActivationSummary,
} from "./model";

const keyDigest = (projectId: string, milestone: ActivationMilestone, eventKey: string) =>
  createHash("sha256")
    .update("hypequery:project-activation:v1\0")
    .update(projectId)
    .update("\0")
    .update(milestone)
    .update("\0")
    .update(eventKey)
    .digest("hex");

export type RecordProjectActivationInput = {
  readonly projectId: string;
  readonly milestone: ActivationMilestone;
  readonly source: ActivationSource;
  /** Stable server-derived identity for this occurrence. It is stored only as a digest. */
  readonly eventKey: string;
  readonly releaseIdentity?: string | null;
  readonly occurredAt?: Date;
};

/**
 * Records an append-only milestone once. The database admits only the first
 * observation for every current milestone, even when racing attempts carry
 * different server-derived event keys. No arbitrary metadata is accepted.
 */
export async function recordProjectActivationEvent(
  input: RecordProjectActivationInput,
): Promise<{ readonly recorded: boolean }> {
  if (!input.eventKey || input.eventKey.length > 512) {
    throw new Error("Activation event keys must contain 1 to 512 characters.");
  }
  const inserted = await db
    .insert(projectActivationEvents)
    .values({
      projectId: input.projectId,
      milestone: input.milestone,
      source: input.source,
      eventKey: keyDigest(input.projectId, input.milestone, input.eventKey),
      releaseIdentity: input.releaseIdentity ?? null,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    })
    // Either the exact event-key retry or another attempt at a first-ever
    // milestone is idempotent. With no conflict target Postgres covers both
    // unique indexes, including the partial first-ever index.
    .onConflictDoNothing()
    .returning({ id: projectActivationEvents.id });
  return { recorded: inserted.length === 1 };
}

/** Safe launchpad state: milestone names and first timestamps, no internal event keys. */
export async function readProjectActivationSummary(projectId: string): Promise<ActivationSummary> {
  const [rows, [project]] = await Promise.all([
    db
      .select({
        milestone: projectActivationEvents.milestone,
        occurredAt: projectActivationEvents.occurredAt,
      })
      .from(projectActivationEvents)
      .where(eq(projectActivationEvents.projectId, projectId))
      .orderBy(asc(projectActivationEvents.occurredAt)),
    db.select({ managedBy: projects.managedBy }).from(projects).where(eq(projects.id, projectId)),
  ]);
  // A code-managed project has no Production chat (the chat route refuses it).
  return activationSummary(rows, { chat: project?.managedBy !== "code" });
}
