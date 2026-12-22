import { and, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";

import { db } from "@/db";
import { deploymentOperations } from "@/db/schema";
import {
  DEPLOYMENT_OPERATION_IN_PROGRESS,
  DEPLOYMENT_OPERATION_STALE_AFTER_MS,
  type DeploymentOperationStatus,
} from "./deployment-operation-status";

/**
 * The operation lifecycle, in one place: each status lists the statuses it may
 * be written from. Every writer below derives its WHERE from this table.
 *
 * - uploading: a retry of a failed submission (a new row is inserted directly).
 * - validating: the upload finished, or a retry skipped the tracked upload.
 * - activating: the release is stored; repeated while activation retries.
 * - live: from any status. Activation is the authority: a release made live from
 *   the dashboard or a draft promotion completes whatever row it had.
 * - failed: only an in-progress operation can fail.
 *
 * `uploading` and `validating` may also restart an abandoned in-progress row
 * (see `isStaleDeploymentOperation`), so a crash never wedges an identity.
 */
const ENTERED_FROM = {
  uploading: ["failed"],
  validating: ["uploading", "failed"],
  activating: ["validating", "activating"],
  live: ["uploading", "validating", "activating", "failed", "live"],
  failed: ["uploading", "validating", "activating"],
} as const satisfies Record<DeploymentOperationStatus, readonly DeploymentOperationStatus[]>;

const RESTARTS_ABANDONED = new Set<DeploymentOperationStatus>(["uploading", "validating"]);

function staleBefore(now: Date) {
  return new Date(now.getTime() - DEPLOYMENT_OPERATION_STALE_AFTER_MS);
}

/** The WHERE clause admitting a write of `next`, derived from `ENTERED_FROM`. */
function mayEnter(next: DeploymentOperationStatus, now: Date): SQL {
  const legal = inArray(deploymentOperations.status, [...ENTERED_FROM[next]]);
  if (!RESTARTS_ABANDONED.has(next)) return legal;
  return or(
    legal,
    and(
      inArray(deploymentOperations.status, [...DEPLOYMENT_OPERATION_IN_PROGRESS]),
      lt(deploymentOperations.updatedAt, staleBefore(now)),
    ),
  )!;
}

/** Exported for tests: whether the table admits `from` → `next` for a live row. */
export function deploymentOperationTransitionAllowed(
  from: DeploymentOperationStatus,
  next: DeploymentOperationStatus,
) {
  return (ENTERED_FROM[next] as readonly DeploymentOperationStatus[]).includes(from);
}

type DeploymentOperationIdentity = {
  releaseIdentity: string;
  bundleIdentity: string;
  projectId: string;
};

type DeploymentOperationActor = {
  createdByUserId: string;
  createdByCredentialId: string | null;
};

const IDENTITY_PATTERN = /^[0-9a-f]{64}$/;
const ERROR_CODE_PATTERN = /^[A-Z0-9_:-]{1,64}$/;

function validIdentity(value: string) {
  return IDENTITY_PATTERN.test(value);
}

function cleanErrorCode(value: string) {
  return ERROR_CODE_PATTERN.test(value) ? value : "HQ_DEPLOYMENT_FAILED";
}

function cleanErrorMessage(value: string) {
  return (
    [...value]
      .map((character) => {
        const point = character.codePointAt(0) ?? 0;
        return point < 0x20 || point === 0x7f ? " " : character;
      })
      .join("")
      .slice(0, 512)
      .trim() || "The deployment could not be completed."
  );
}

function assertIdentities(input: DeploymentOperationIdentity) {
  if (!validIdentity(input.releaseIdentity) || !validIdentity(input.bundleIdentity)) {
    throw new Error("Deployment operation identities are invalid.");
  }
}

/**
 * Starts tracking a submission. Returns the attempt the caller now owns, or
 * null when another in-flight submission of the same release owns the row (or
 * the identity belongs to another bundle or project): only the owner may later
 * record its failure, so a concurrent loser never flips the winner's row.
 */
export async function beginDeploymentOperation(
  input: DeploymentOperationIdentity & DeploymentOperationActor,
): Promise<number | null> {
  assertIdentities(input);
  const now = new Date();
  const inserted = await db
    .insert(deploymentOperations)
    .values({
      ...input,
      status: "uploading",
      startedAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ attempt: deploymentOperations.attempt });
  if (inserted.length > 0) return inserted[0]!.attempt;

  const retried = await db
    .update(deploymentOperations)
    .set({
      status: "uploading",
      attempt: sql`${deploymentOperations.attempt} + 1`,
      errorCode: null,
      errorMessage: null,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
    })
    .where(
      and(
        eq(deploymentOperations.releaseIdentity, input.releaseIdentity),
        eq(deploymentOperations.bundleIdentity, input.bundleIdentity),
        eq(deploymentOperations.projectId, input.projectId),
        mayEnter("uploading", now),
      ),
    )
    .returning({ attempt: deploymentOperations.attempt });
  return retried[0]?.attempt ?? null;
}

/**
 * Returns the attempt this write moved into validating, or null when the row
 * is already further along under another submission (which then owns it).
 */
export async function markDeploymentOperationValidating(
  input: DeploymentOperationIdentity & DeploymentOperationActor,
): Promise<number | null> {
  assertIdentities(input);
  const now = new Date();
  const inserted = await db
    .insert(deploymentOperations)
    .values({
      ...input,
      status: "validating",
      startedAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ attempt: deploymentOperations.attempt });
  if (inserted.length > 0) return inserted[0]!.attempt;
  const updated = await db
    .update(deploymentOperations)
    .set({
      status: "validating",
      // A retry after a failure, or of an abandoned row, is a new attempt.
      attempt: sql`case when ${deploymentOperations.status} = 'uploading' and ${deploymentOperations.updatedAt} >= ${staleBefore(now).toISOString()}::timestamptz then ${deploymentOperations.attempt} else ${deploymentOperations.attempt} + 1 end`,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
      completedAt: null,
    })
    .where(
      and(
        eq(deploymentOperations.releaseIdentity, input.releaseIdentity),
        eq(deploymentOperations.bundleIdentity, input.bundleIdentity),
        eq(deploymentOperations.projectId, input.projectId),
        mayEnter("validating", now),
      ),
    )
    .returning({ attempt: deploymentOperations.attempt });
  return updated[0]?.attempt ?? null;
}

export async function markDeploymentOperationActivating(releaseIdentity: string) {
  const now = new Date();
  await db
    .update(deploymentOperations)
    .set({ status: "activating", updatedAt: now })
    .where(
      and(eq(deploymentOperations.releaseIdentity, releaseIdentity), mayEnter("activating", now)),
    );
}

export async function markDeploymentOperationLive(releaseIdentity: string) {
  const now = new Date();
  await db
    .update(deploymentOperations)
    .set({
      status: "live",
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
      completedAt: now,
    })
    .where(and(eq(deploymentOperations.releaseIdentity, releaseIdentity), mayEnter("live", now)));
}

/**
 * Records a failure. With `attempt`, only that attempt's row is failed: a
 * submission that lost a race (or was superseded by a retry) leaves the
 * current attempt alone.
 */
export async function markDeploymentOperationFailed(
  releaseIdentity: string,
  error: { code: string; message: string },
  attempt?: number,
) {
  const now = new Date();
  await db
    .update(deploymentOperations)
    .set({
      status: "failed",
      errorCode: cleanErrorCode(error.code),
      errorMessage: cleanErrorMessage(error.message),
      updatedAt: now,
      completedAt: now,
    })
    .where(
      and(
        eq(deploymentOperations.releaseIdentity, releaseIdentity),
        mayEnter("failed", now),
        attempt === undefined ? undefined : eq(deploymentOperations.attempt, attempt),
      ),
    );
}
