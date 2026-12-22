import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { clearPendingEdits } from "./pending-edits";

export type DraftSaveTask = {
  expected: unknown;
  pending: boolean;
  result?: DraftState;
  error?: { message: string; status?: number };
};
const tasks = new Map<string, DraftSaveTask>();
const listeners = new Set<() => void>();
export function subscribeDraftSaves(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const readDraftSave = (id: string) => tasks.get(id);
const publish = (id: string, task: DraftSaveTask) => {
  tasks.set(id, task);
  for (const listener of listeners) listener();
};

/** One writer per draft across navigation. Completion must survive editor unmount. */
export async function startDraftSave(
  id: string,
  expected: unknown,
  request: () => Promise<DraftState>,
) {
  if (tasks.get(id)?.pending) return;
  publish(id, { expected, pending: true });
  try {
    const result = await request();
    clearPendingEdits(id, expected);
    publish(id, { expected, pending: false, result });
  } catch (error) {
    publish(id, {
      expected,
      pending: false,
      error: {
        message: error instanceof Error ? error.message : "Could not save the changes.",
        status: (error as { status?: number })?.status,
      },
    });
  }
}
// Finished saves an editor already applied. Kept with the store, not the editor: an editor
// that mounts again (the Chat | Model toggle, navigation) must not apply an old result over
// a draft that has moved on since, which reverted it and left later saves on a stale revision.
const applied = new WeakSet<DraftSaveTask>();
/** Claims a finished save's outcome: true only for the first editor to ask. */
export function claimDraftSave(task: DraftSaveTask) {
  if (task.pending || applied.has(task)) return false;
  applied.add(task);
  return true;
}
export function retryDraftSave(id: string, expected: DraftSaveTask) {
  if (tasks.get(id) !== expected || expected.pending) return;
  tasks.delete(id);
  for (const listener of listeners) listener();
}
