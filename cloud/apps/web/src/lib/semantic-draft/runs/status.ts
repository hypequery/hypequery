/**
 * The onboarding run's statuses, without the server-only run state (state.ts
 * hashes with node:crypto), so the browser can share them.
 */
export const runStatuses = ["queued", "running", "paused", "completed", "cancelled"] as const;
export type RunStatus = (typeof runStatuses)[number];

/** A worker has or will have the run: it moves on its own, so it is polled. */
export const activeRunStatuses = ["queued", "running"] as const satisfies readonly RunStatus[];
export function isActiveRun(status: string): boolean {
  return (activeRunStatuses as readonly string[]).includes(status);
}

export const cellStatuses = [
  "pending",
  "running",
  "passed",
  "finding",
  "observed",
  "skipped",
] as const;
export type CellStatus = (typeof cellStatuses)[number];

/** A cell with a result; resume keeps it while its inputs and evidence still match. */
export const finishedCellStatuses = [
  "passed",
  "finding",
  "observed",
  "skipped",
] as const satisfies readonly CellStatus[];
export function isFinishedCell(status: string): boolean {
  return (finishedCellStatuses as readonly string[]).includes(status);
}
