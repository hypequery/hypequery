import { AsyncLocalStorage } from "node:async_hooks";

type VersionActivation = {
  userId: string;
  credentialId?: string;
  /** Existing version to reactivate, never a new publication. */
  rollbackVersion?: number;
};
const versionActivation = new AsyncLocalStorage<VersionActivation>();
export function withVersionActivation<T>(input: VersionActivation, callback: () => T) {
  return versionActivation.run(input, callback);
}

/**
 * The protocol control plane calls the registry without its caller, so the
 * authorizer records the actor here for the rest of the request.
 */
const protocolActor = new AsyncLocalStorage<{ actor?: VersionActivation }>();
export function withProtocolActivationActor<T>(callback: () => T) {
  return protocolActor.run({}, callback);
}
export function recordProtocolActivationActor(actor: { userId: string; credentialId?: string }) {
  const slot = protocolActor.getStore();
  if (slot) slot.actor = { userId: actor.userId, credentialId: actor.credentialId };
}

export function currentVersionActivation() {
  return versionActivation.getStore() ?? protocolActor.getStore()?.actor;
}
