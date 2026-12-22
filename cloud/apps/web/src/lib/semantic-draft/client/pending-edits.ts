/** Tab-local recovery for client navigation. Never serialized or sent to the server. */
const pending = new Map<string, unknown>();
const listeners = new Set<() => void>();
let snapshot = "";
const warn = (event: BeforeUnloadEvent) => event.preventDefault();

export function pendingDraftIds() {
  return snapshot;
}
export function subscribePendingEdits(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function readPendingEdits<T>(draftId: string): T | undefined {
  return pending.get(draftId) as T | undefined;
}
export function retainPendingEdits(draftId: string, value: unknown | undefined) {
  const wasEmpty = pending.size === 0;
  if (value === undefined) pending.delete(draftId);
  else pending.set(draftId, value);
  snapshot = JSON.stringify([...pending.keys()]);
  if (pending.size === 0) snapshot = "";
  if (typeof window !== "undefined") {
    if (wasEmpty && pending.size) window.addEventListener("beforeunload", warn);
    if (!pending.size) window.removeEventListener("beforeunload", warn);
  }
  for (const listener of listeners) listener();
}

/** A late Save from an unmounted editor must not erase newer recovered inputs. */
export function clearPendingEdits(draftId: string, expected: unknown) {
  if (pending.get(draftId) === expected) retainPendingEdits(draftId, undefined);
}
