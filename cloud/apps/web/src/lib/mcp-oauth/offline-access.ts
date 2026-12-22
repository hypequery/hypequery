import { and, arrayContains, eq, inArray, lt } from "drizzle-orm";

import { db } from "@/db";
import { oauthRefreshToken, session } from "@/db/schema";

/**
 * Lets a connection outlive the browser session that approved it.
 *
 * A refresh token is issued only with `offline_access`, which means access
 * while the user is away. Better Auth honours that when a session ends by
 * sign-out or by its row being deleted: the token's `session_id` is cleared
 * (ON DELETE SET NULL) and it carries on. It does not when a session merely
 * passes its expiry and the row is still there. A refresh then succeeds, but
 * the new access token names the expired session and introspection reports it
 * inactive, so the client is refused until that row happens to be deleted.
 *
 * This treats expiry as the end it is: before a refresh, the client's
 * `offline_access` refresh tokens are released from any session past its
 * expiry, exactly as deleting the row would release them. The access token the
 * refresh then issues names no session.
 *
 * Nothing about revocation changes. Every call still checks that the grant is
 * live and the member still belongs (`authenticateConnectorToken`, the MCP
 * grant claim), and a refresh token is still spent on use.
 *
 * @returns how many refresh tokens were released.
 */
export async function releaseRefreshTokensFromExpiredSessions(
  clientId: string,
  now: Date = new Date(),
): Promise<number> {
  const expired = db.select({ id: session.id }).from(session).where(lt(session.expiresAt, now));
  const released = await db
    .update(oauthRefreshToken)
    .set({ sessionId: null })
    .where(
      and(
        eq(oauthRefreshToken.clientId, clientId),
        arrayContains(oauthRefreshToken.scopes, ["offline_access"]),
        inArray(oauthRefreshToken.sessionId, expired),
      ),
    )
    .returning({ id: oauthRefreshToken.id });
  return released.length;
}
