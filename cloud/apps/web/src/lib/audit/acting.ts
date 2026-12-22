import { currentAuditRequestActor, type AuditRequestVia } from "./actor";
import { SYSTEM_ACTOR, userActor, type AuditActor } from "./events";

/** Who an event names, and the way they reached the app when it wasn't a browser session. */
export type AuditActing = { readonly actor: AuditActor; readonly via?: AuditRequestVia };

/** Who the request acts for, with the token or grant they used. */
export function requestAuditActing(): AuditActing {
  const current = currentAuditRequestActor();
  if (!current) return { actor: SYSTEM_ACTOR };
  return {
    actor: userActor(current.userId, current.credentialId),
    ...(current.via ? { via: current.via } : {}),
  };
}

/**
 * `userId`, with the request's management token or connector grant when they
 * are the one acting, so a change through `/v1` or the connector is told apart
 * from the same change in the dashboard.
 */
export function auditActingFor(userId: string): AuditActing {
  const current = currentAuditRequestActor();
  return current?.userId === userId ? requestAuditActing() : { actor: userActor(userId) };
}

/** Event metadata with `via` added when the member acted through a token or grant. */
export function withVia<T extends Record<string, unknown>>(
  metadata: T,
  acting: AuditActing,
): T & { via?: AuditRequestVia } {
  return acting.via ? { ...metadata, via: acting.via } : metadata;
}
