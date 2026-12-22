import type { CellStatus, RunStatus } from "./status";

export type RunCell = {
  id: string;
  check: "grain" | "semantics" | "measures" | "joins" | "history" | "anchor";
  table?: string;
  fingerprint: string;
  status: CellStatus;
  attempts: number;
  reason?: string;
  entryIds: string[];
  finishedAt?: string;
};
export type RunState = {
  id: string;
  status: RunStatus;
  actorId: string;
  connection: string;
  consentRevision: number;
  cells: RunCell[];
  tables: string[];
  revision: number;
  reason?: string;
  updatedAt: string;
  lease?: string;
  leaseUntil?: string;
  retryAfter?: string;
};
