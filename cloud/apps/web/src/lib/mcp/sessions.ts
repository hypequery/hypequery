import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { mcpSessions } from "@/db/schema";
import type { McpPrincipalContext } from "./authorization";

/**
 * Sessions expire 12 hours after initialization or the last tools/list that
 * records an active generation. Other requests do not extend the expiry.
 * An expired client initializes again. Expiry rejects lookups; the rows of
 * expired and closed sessions are deleted as the project opens new ones.
 */
export const MCP_SESSION_TTL_MS = 12 * 60 * 60 * 1_000;
/** Dead sessions one open deletes at most, so a long-idle project catches up over a few. */
const PRUNE_BATCH = 100;

export interface McpSession {
  readonly id: string;
  readonly projectId: string;
  /** The generation whose manifest this client last listed, if it has listed. */
  readonly listedActivationRevision: string | null;
}

/**
 * Why a presented session id was not usable. Unknown, expired, closed and
 * another caller's are one answer, looked up as one: a caller cannot tell an
 * expired session from someone else's, and cannot probe for live session ids.
 */
export type McpSessionRejection = "unknown";

export type McpSessionLookup =
  | { readonly ok: true; readonly session: McpSession }
  | { readonly ok: false; readonly reason: McpSessionRejection };

function actorOf(principal: McpPrincipalContext): { kind: string; id: string } {
  // Each end user behind one credential gets their own sessions. The
  // subject is the customer's identifier, so only a digest of it is stored.
  // Subjects are only unique within a tenant (two customers can both have a
  // "user-1"), so the tenant is part of the identity too.
  if (principal.endUser && principal.actor.kind === "credential") {
    const subject = createHash("sha256")
      .update(`${principal.tenantId ?? ""}\0${principal.endUser.subject}`)
      .digest("hex");
    return { kind: "end-user", id: `${principal.actor.credentialId}:${subject}` };
  }
  return principal.actor.kind === "credential"
    ? { kind: "credential", id: principal.actor.credentialId }
    : { kind: "session", id: principal.actor.userId };
}

/** Opens a session for a client that has just initialized. */
export async function openMcpSession(
  principal: McpPrincipalContext,
  now = new Date(),
): Promise<McpSession> {
  const actor = actorOf(principal);
  const id = randomUUID();
  await db.execute(sql`
    DELETE FROM mcp_session WHERE id IN (
      SELECT id FROM mcp_session
      WHERE project_id = ${principal.projectId}
        AND (expires_at <= ${now.toISOString()}::timestamptz OR closed_at IS NOT NULL)
      LIMIT ${PRUNE_BATCH}
    )
  `);
  await db.insert(mcpSessions).values({
    id,
    projectId: principal.projectId,
    actorKind: actor.kind,
    actorId: actor.id,
    expiresAt: new Date(now.getTime() + MCP_SESSION_TTL_MS),
  });
  return Object.freeze({
    id,
    projectId: principal.projectId,
    listedActivationRevision: null,
  });
}

/**
 * Resolves a presented session id for this caller.
 *
 * The actor is part of the lookup rather than checked afterwards. A session id
 * is a bearer value in the request path, and matching it against the caller
 * that opened it means learning one is not enough to use it.
 */
export async function readMcpSession(
  sessionId: string,
  principal: McpPrincipalContext,
  now = new Date(),
): Promise<McpSessionLookup> {
  const actor = actorOf(principal);
  const rows = await db
    .select({
      id: mcpSessions.id,
      projectId: mcpSessions.projectId,
      listedActivationRevision: mcpSessions.listedActivationRevision,
    })
    .from(mcpSessions)
    .where(
      and(
        eq(mcpSessions.id, sessionId),
        eq(mcpSessions.projectId, principal.projectId),
        eq(mcpSessions.actorKind, actor.kind),
        eq(mcpSessions.actorId, actor.id),
        isNull(mcpSessions.closedAt),
        gt(mcpSessions.expiresAt, now),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return { ok: false, reason: "unknown" };
  return { ok: true, session: Object.freeze(row) };
}

/**
 * Records the generation a client was just handed, and extends the session,
 * while it is open and unexpired: an ended session is never brought back.
 *
 * Written after the manifest is built rather than before, so a listing that
 * failed cannot leave the client pinned to a generation it never received.
 */
export async function recordListedGeneration(
  sessionId: string,
  activationRevision: string,
  now = new Date(),
): Promise<void> {
  await db
    .update(mcpSessions)
    .set({
      listedActivationRevision: activationRevision,
      listedAt: now,
      expiresAt: new Date(now.getTime() + MCP_SESSION_TTL_MS),
    })
    .where(
      and(
        eq(mcpSessions.id, sessionId),
        isNull(mcpSessions.closedAt),
        gt(mcpSessions.expiresAt, now),
      ),
    );
}

/** Closes a session in response to the client's DELETE. */
export async function closeMcpSession(
  sessionId: string,
  principal: McpPrincipalContext,
  now = new Date(),
): Promise<boolean> {
  const lookup = await readMcpSession(sessionId, principal, now);
  if (!lookup.ok) return false;
  await db
    .update(mcpSessions)
    .set({ closedAt: now })
    .where(and(eq(mcpSessions.id, sessionId), isNull(mcpSessions.closedAt)));
  return true;
}
