import { and, eq, gt, lt, sql } from "drizzle-orm";

import { db } from "@/db";
import { cliDeviceAuthorization, projects } from "@/db/schema";
import {
  DEVICE_AUTHORIZATION_TTL_MS,
  DEVICE_MAX_POLL_INTERVAL_SECONDS,
  DEVICE_POLL_INTERVAL_SECONDS,
  DEVICE_SLOW_DOWN_STEP_SECONDS,
  hashDeviceCode,
  hashUserCode,
  issueDeviceCode,
  issueUserCode,
} from "./device-code";

/**
 * The device-authorization store (RFC 8628). Every write is one
 * statement, because Neon's HTTP driver has no interactive transactions:
 * approval, denial and the claim each move the row out of its state only if
 * it is still in it, so a user code is approved at most once and a device
 * code yields at most one token.
 */

/** A poll a little early still counts as on time: timers and the network drift. */
const POLL_GRACE_MS = 1_000;

export async function createDeviceAuthorization(input: {
  readonly requestedProject?: string | null;
  readonly requestedCapabilities?: readonly string[] | null;
  readonly now?: Date;
}) {
  const now = input.now ?? new Date();
  await db.delete(cliDeviceAuthorization).where(lt(cliDeviceAuthorization.expiresAt, now));
  const expiresAt = new Date(now.getTime() + DEVICE_AUTHORIZATION_TTL_MS);
  // A live user code is unique. A collision is about one in 10^10 per pending
  // request; drawing again is cheaper than reasoning about it.
  for (let attempt = 0; ; attempt += 1) {
    const device = issueDeviceCode();
    const userCode = issueUserCode();
    const inserted = await db
      .insert(cliDeviceAuthorization)
      .values({
        hashedDeviceCode: device.hashedCode,
        hashedUserCode: hashUserCode(userCode),
        requestedProject: input.requestedProject ?? null,
        requestedCapabilities: input.requestedCapabilities
          ? [...input.requestedCapabilities]
          : null,
        intervalSeconds: DEVICE_POLL_INTERVAL_SECONDS,
        expiresAt,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: cliDeviceAuthorization.id });
    if (inserted[0]) {
      return {
        id: inserted[0].id,
        deviceCode: device.code,
        userCode,
        expiresAt,
        interval: DEVICE_POLL_INTERVAL_SECONDS,
      };
    }
    if (attempt >= 2) throw new Error("Could not allocate a device user code.");
  }
}

export type PendingDeviceAuthorization = {
  readonly id: string;
  readonly requestedProject: string | null;
  readonly requestedCapabilities: readonly string[] | null;
  readonly expiresAt: Date;
  /** When the CLI started this sign-in, shown on the approval page. */
  readonly createdAt: Date;
};

/** A user code still waiting for approval, or null (unknown, used or expired). */
export async function findPendingDeviceAuthorization(input: {
  readonly userCode: string;
  readonly now?: Date;
}): Promise<PendingDeviceAuthorization | null> {
  const now = input.now ?? new Date();
  const [row] = await db
    .select({
      id: cliDeviceAuthorization.id,
      requestedProject: cliDeviceAuthorization.requestedProject,
      requestedCapabilities: cliDeviceAuthorization.requestedCapabilities,
      expiresAt: cliDeviceAuthorization.expiresAt,
      createdAt: cliDeviceAuthorization.createdAt,
    })
    .from(cliDeviceAuthorization)
    .where(
      and(
        eq(cliDeviceAuthorization.hashedUserCode, hashUserCode(input.userCode)),
        eq(cliDeviceAuthorization.status, "pending"),
        gt(cliDeviceAuthorization.expiresAt, now),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Approves a pending user code for a member. The update only lands while the
 * code is pending and unexpired, the user is still a member of the
 * organisation, and the project (if any) belongs to it. False otherwise.
 */
export async function approveDeviceAuthorization(input: {
  readonly userCode: string;
  readonly userId: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly projectLimited: boolean;
  readonly now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const approved = await db
    .update(cliDeviceAuthorization)
    .set({
      status: "approved",
      userId: input.userId,
      organizationId: input.organizationId,
      projectId: input.projectId,
      projectLimited: input.projectLimited && input.projectId !== null,
      approvedAt: now,
    })
    .where(
      and(
        eq(cliDeviceAuthorization.hashedUserCode, hashUserCode(input.userCode)),
        eq(cliDeviceAuthorization.status, "pending"),
        gt(cliDeviceAuthorization.expiresAt, now),
        sql`EXISTS (
          SELECT 1 FROM member m
          WHERE m.organization_id = ${input.organizationId} AND m.user_id = ${input.userId}
        )`,
        sql`(${input.projectId}::text IS NULL OR EXISTS (
          SELECT 1 FROM project p
          WHERE p.id = ${input.projectId}::text AND p.organization_id = ${input.organizationId}
        ))`,
      ),
    )
    .returning({ id: cliDeviceAuthorization.id });
  return approved.length === 1;
}

/** Refuses a pending user code; the CLI's next poll gets `access_denied`. */
export async function denyDeviceAuthorization(input: {
  readonly userCode: string;
  readonly now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const denied = await db
    .update(cliDeviceAuthorization)
    .set({ status: "denied" })
    .where(
      and(
        eq(cliDeviceAuthorization.hashedUserCode, hashUserCode(input.userCode)),
        eq(cliDeviceAuthorization.status, "pending"),
        gt(cliDeviceAuthorization.expiresAt, now),
      ),
    )
    .returning({ id: cliDeviceAuthorization.id });
  return denied.length === 1;
}

export type ClaimedDeviceAuthorization = {
  readonly id: string;
  readonly userId: string;
  readonly organizationId: string;
  /** Read live when the approval is claimed, i.e. when the token is minted. */
  readonly project: {
    readonly id: string;
    readonly slug: string;
    readonly protocolName: string;
  } | null;
  readonly projectLimited: boolean;
  readonly requestedCapabilities: readonly string[] | null;
};

export type DevicePoll =
  | { readonly kind: "invalid_grant" }
  | { readonly kind: "expired_token" }
  | { readonly kind: "access_denied" }
  | { readonly kind: "authorization_pending"; readonly interval: number }
  | { readonly kind: "slow_down"; readonly interval: number }
  | { readonly kind: "approved"; readonly authorization: ClaimedDeviceAuthorization };

type PollRow = {
  id: string;
  status: string;
  expires_at: string | Date;
  interval_seconds: number;
  too_fast: boolean;
};

/**
 * One poll of a device code. Records the poll and, when it came sooner than
 * the interval allows while still pending, raises the interval (`slow_down`).
 * An approved request is claimed here, once: the caller mints the token,
 * and hands the claim back (`restoreDeviceApproval`) if it can't.
 */
export async function pollDeviceAuthorization(input: {
  readonly deviceCode: string;
  readonly now?: Date;
}): Promise<DevicePoll> {
  const now = input.now ?? new Date();
  const at = now.toISOString();
  const early = sql`(prev.last_polled_at IS NOT NULL
    AND prev.last_polled_at > ${at}::timestamptz
      - make_interval(secs => prev.interval_seconds)
      + ${POLL_GRACE_MS}::double precision * interval '1 millisecond')`;
  const polled = await db.execute(sql`
    WITH prev AS (
      SELECT id, status, last_polled_at, interval_seconds
      FROM cli_device_authorization
      WHERE hashed_device_code = ${hashDeviceCode(input.deviceCode)}
      FOR UPDATE
    )
    UPDATE cli_device_authorization d
    SET last_polled_at = ${at}::timestamptz,
      interval_seconds = CASE
        WHEN prev.status = 'pending' AND ${early}
          THEN LEAST(prev.interval_seconds + ${DEVICE_SLOW_DOWN_STEP_SECONDS},
            ${DEVICE_MAX_POLL_INTERVAL_SECONDS})
        ELSE prev.interval_seconds
      END
    FROM prev
    WHERE d.id = prev.id
    RETURNING d.id, d.status, d.expires_at, d.interval_seconds, ${early} AS too_fast
  `);
  const row = (polled as unknown as { rows: PollRow[] }).rows[0];
  if (!row) return { kind: "invalid_grant" };
  if (new Date(row.expires_at).getTime() <= now.getTime()) return { kind: "expired_token" };
  if (row.status === "denied") return { kind: "access_denied" };
  // Spent: its token was issued already. A second exchange gets nothing.
  if (row.status === "consumed") return { kind: "invalid_grant" };
  if (row.status === "pending") {
    return row.too_fast
      ? { kind: "slow_down", interval: row.interval_seconds }
      : { kind: "authorization_pending", interval: row.interval_seconds };
  }

  const claimed = await db
    .update(cliDeviceAuthorization)
    .set({ status: "consumed", consumedAt: now })
    .where(
      and(
        eq(cliDeviceAuthorization.id, row.id),
        eq(cliDeviceAuthorization.status, "approved"),
        gt(cliDeviceAuthorization.expiresAt, now),
      ),
    )
    .returning({
      id: cliDeviceAuthorization.id,
      userId: cliDeviceAuthorization.userId,
      organizationId: cliDeviceAuthorization.organizationId,
      projectId: cliDeviceAuthorization.projectId,
      projectLimited: cliDeviceAuthorization.projectLimited,
      requestedCapabilities: cliDeviceAuthorization.requestedCapabilities,
    });
  const claim = claimed[0];
  if (!claim?.userId || !claim.organizationId) return { kind: "invalid_grant" };

  let project: { id: string; slug: string; protocolName: string } | null = null;
  if (claim.projectId) {
    const [found] = await db
      .select({ id: projects.id, slug: projects.slug, protocolName: projects.protocolName })
      .from(projects)
      .where(eq(projects.id, claim.projectId))
      .limit(1)
      .catch(async (error: unknown) => {
        // Nothing was minted: the next poll may claim it again.
        await restoreDeviceApproval({ id: claim.id, now }).catch(() => false);
        throw error;
      });
    // Gone since approval: never fall back to a token for the whole organisation.
    if (!found) return { kind: "invalid_grant" };
    project = found;
  }
  return {
    kind: "approved",
    authorization: {
      id: claim.id,
      userId: claim.userId,
      organizationId: claim.organizationId,
      project,
      projectLimited: claim.projectLimited,
      requestedCapabilities: claim.requestedCapabilities,
    },
  };
}

/**
 * Puts a claimed approval back when its token could not be minted, so the
 * CLI's next poll claims it again. Only a `consumed`, unexpired row moves.
 */
export async function restoreDeviceApproval(input: {
  readonly id: string;
  readonly now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const restored = await db
    .update(cliDeviceAuthorization)
    .set({ status: "approved", consumedAt: null })
    .where(
      and(
        eq(cliDeviceAuthorization.id, input.id),
        eq(cliDeviceAuthorization.status, "consumed"),
        gt(cliDeviceAuthorization.expiresAt, now),
      ),
    )
    .returning({ id: cliDeviceAuthorization.id });
  return restored.length === 1;
}

/** A project of this organisation by ID, for the project chosen on the approval page. */
export async function findOrganizationProject(
  organizationId: string,
  projectId: string,
): Promise<{ readonly id: string; readonly slug: string } | null> {
  const [row] = await db
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.id, projectId)))
    .limit(1);
  return row ?? null;
}
