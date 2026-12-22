import { createHash, randomBytes } from "node:crypto";

import { and, eq, gt, isNull } from "drizzle-orm";

import { db } from "@/db";
import { connectionLinks } from "@/db/schema";

/**
 * One-time links to the connection form (decision 0020). The connector
 * gives Claude a link instead of taking a password: the member opens it,
 * enters the ClickHouse details in the dashboard, and Claude checks the saved
 * connection. A link isn't a credential: it opens only for the member who
 * asked, signed in, once, within its lifetime.
 */

export const CONNECTION_LINK_LIFETIME_MS = 15 * 60 * 1000;
const PREFIX = "hqcl_";
const TOKEN = /^hqcl_[A-Za-z0-9_-]{43}$/;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createConnectionLink(input: {
  readonly organizationId: string;
  readonly projectId: string;
  readonly userId: string;
  readonly now?: Date;
}): Promise<{ readonly token: string; readonly expiresAt: Date }> {
  const token = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date((input.now ?? new Date()).getTime() + CONNECTION_LINK_LIFETIME_MS);
  await db.insert(connectionLinks).values({
    tokenHash: hashOf(token),
    organizationId: input.organizationId,
    projectId: input.projectId,
    userId: input.userId,
    expiresAt,
  });
  return { token, expiresAt };
}

export type ConnectionLink = {
  readonly organizationId: string;
  readonly projectId: string;
  readonly expiresAt: Date;
};

/** The link, if it's this member's, unused and unexpired; otherwise null. */
export async function readConnectionLink(
  token: string,
  userId: string,
  now = new Date(),
): Promise<ConnectionLink | null> {
  if (!TOKEN.test(token)) return null;
  const rows = await db
    .select({
      organizationId: connectionLinks.organizationId,
      projectId: connectionLinks.projectId,
      expiresAt: connectionLinks.expiresAt,
    })
    .from(connectionLinks)
    .where(
      and(
        eq(connectionLinks.tokenHash, hashOf(token)),
        eq(connectionLinks.userId, userId),
        isNull(connectionLinks.usedAt),
        gt(connectionLinks.expiresAt, now),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Marks the link used; false when it was already used or has expired. The
 * update is the claim: of two concurrent saves, only one gets true.
 */
export async function consumeConnectionLink(token: string, userId: string, now = new Date()) {
  if (!TOKEN.test(token)) return false;
  const rows = await db
    .update(connectionLinks)
    .set({ usedAt: now })
    .where(
      and(
        eq(connectionLinks.tokenHash, hashOf(token)),
        eq(connectionLinks.userId, userId),
        isNull(connectionLinks.usedAt),
        gt(connectionLinks.expiresAt, now),
      ),
    )
    .returning({ tokenHash: connectionLinks.tokenHash });
  return rows.length > 0;
}

/** Undoes a claim whose save failed, so a wrong password can be corrected on the same link. */
export async function releaseConnectionLink(token: string, userId: string, claimedAt: Date) {
  if (!TOKEN.test(token)) return;
  await db
    .update(connectionLinks)
    .set({ usedAt: null })
    .where(
      and(
        eq(connectionLinks.tokenHash, hashOf(token)),
        eq(connectionLinks.userId, userId),
        eq(connectionLinks.usedAt, claimedAt),
      ),
    );
}
