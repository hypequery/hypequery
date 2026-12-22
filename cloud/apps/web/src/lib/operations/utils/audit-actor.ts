import type { AuditRequestActor } from "@/lib/audit/actor";
import type { OperationActor } from "../define";

/** Who the audit log names, and the token or grant they acted through. */
export function auditActor(actor: OperationActor): AuditRequestActor {
  if (actor.via === "management-token") {
    return {
      userId: actor.userId,
      via: "management-token",
      credentialId: actor.managementToken?.id ?? null,
    };
  }
  if (actor.via === "oauth") {
    return {
      userId: actor.userId,
      via: "connector",
      credentialId: actor.connectorGrant?.id ?? null,
    };
  }
  return { userId: actor.userId };
}

/**
 * Runs `work` with the operation's actor as the request's audit actor, so the
 * events it writes say whether a management token or a connector grant made
 * the change, and which one.
 */
export async function asAuditedActor<T>(actor: OperationActor, work: () => Promise<T>) {
  const { withAuditRequestActor } = await import("@/lib/audit/actor");
  return withAuditRequestActor(auditActor(actor), work);
}
