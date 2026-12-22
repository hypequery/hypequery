import { AsyncLocalStorage } from "node:async_hooks";

/**
 * How a member reached the app when it wasn't a browser session: a
 * management token (`hqmt_v1_`) or a connector grant. A session records none.
 */
export type AuditRequestVia = "management-token" | "connector";

export type AuditRequestActor = {
  readonly userId: string;
  readonly via?: AuditRequestVia;
  /** The management token or connector grant the member acted through. */
  readonly credentialId?: string | null;
};

/**
 * Better Auth's organization hooks name the member being changed but not who
 * changed them. The auth route, or a registry operation acting for a member,
 * records who acted here for the rest of the request so the hooks can
 * attribute their audit events.
 */
const requestActor = new AsyncLocalStorage<AuditRequestActor>();

export function withAuditRequestActor<T>(
  actor: string | AuditRequestActor | null | undefined,
  callback: () => T,
) {
  const store = typeof actor === "string" ? { userId: actor } : actor;
  return store?.userId ? requestActor.run(store, callback) : callback();
}

export function currentAuditRequestActor(): AuditRequestActor | null {
  return requestActor.getStore() ?? null;
}

export function currentAuditRequestUserId(): string | null {
  return requestActor.getStore()?.userId ?? null;
}
