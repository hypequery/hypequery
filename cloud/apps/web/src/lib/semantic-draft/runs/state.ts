import { createHash } from "node:crypto";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { datasetTables } from "@/lib/datasets/dataset-source";
import type { RunCell, RunState } from "./run-state";
import { isFinishedCell } from "./status";

export type { RunCell, RunState } from "./run-state";
export {
  activeRunStatuses,
  cellStatuses,
  finishedCellStatuses,
  isActiveRun,
  isFinishedCell,
  runStatuses,
  type CellStatus,
  type RunStatus,
} from "./status";
export const RUN_LIMITS = {
  tables: 20,
  cells: 64,
  batchMs: 35_000,
  leaseMs: 90_000,
  maxAttempts: 3,
  // v2: semantics cells also measure scales, snapshot keys and flag columns.
  catalog: "observations-v2",
} as const;
export function stableHash(value: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, item]) => [k, sorted(item)]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(sorted(value)))
    .digest("hex");
}
export function sourceSchema(schema: DiscoveredSchema, tables: readonly string[]) {
  return {
    database: schema.database,
    tables: schema.tables
      .filter((table) => tables.includes(table.name))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
export function runCells(
  draft: SemanticDraft,
  connection: string,
  consentRevision: number,
): RunCell[] {
  const selected = [
    ...new Set(draft.setupAnswers?.tables ?? datasetTables(draft.contract.datasets)),
  ];
  if (
    !selected.length ||
    selected.length > RUN_LIMITS.tables ||
    selected.some(
      (name) => !draft.schema.tables.some((table) => table.name === name && table.supported),
    )
  )
    throw new Error("Choose between 1 and 20 supported sources before starting a run.");
  const cell = (check: RunCell["check"], table?: string): RunCell => ({
    id: `${check}:${table ?? "model"}`,
    check,
    ...(table ? { table } : {}),
    fingerprint: stableHash([
      RUN_LIMITS.catalog,
      connection,
      check,
      sourceSchema(draft.schema, table ? [table] : selected),
      check === "grain"
        ? null
        : table
          ? draft.contract.datasets.filter((dataset) => dataset.source === table)
          : draft.contract,
      check === "semantics" ? (draft.schema.columnSemantics?.unitBindings ?? []) : null,
      check === "history" || check === "joins" ? consentRevision : null,
      check === "joins" ? (draft.schema.queryHistory ?? null) : null,
    ]),
    status: "pending",
    attempts: 0,
    entryIds: [],
  });
  return [
    ...selected.flatMap((table) => [cell("grain", table), cell("semantics", table)]),
    cell("measures"),
    cell("history"),
    cell("joins"),
    cell("anchor"),
  ];
}
/**
 * A finished cell whose evidence is no longer in the draft's schema: a re-read
 * (rescan) replaces the schema with a fresh discovery, which carries none of
 * the run's checks, while the cell's fingerprint (sources and model) still
 * matches. Skipped cells wrote nothing that can go missing.
 */
export function evidenceMissing(
  cell: Pick<RunCell, "check" | "table" | "status">,
  schema: DiscoveredSchema,
) {
  if (!isFinishedCell(cell.status) || cell.status === "skipped") return false;
  switch (cell.check) {
    case "grain":
      return !schema.grainChecks?.some((check) => check.table === cell.table);
    case "semantics":
      return !schema.columnSemantics;
    case "measures":
      return !schema.measureChecks;
    case "history":
      return !schema.queryHistory;
    case "joins":
      return !schema.joinCandidates;
    case "anchor":
      return false;
  }
}
export function reconcileRun(
  previous: RunState | undefined,
  cells: RunCell[],
  options: {
    id: string;
    actorId: string;
    connection: string;
    consentRevision: number;
    revision: number;
    now: string;
    /** The draft's schema now: finished cells whose evidence it lost run again. */
    schema: DiscoveredSchema;
  },
): RunState {
  if (
    previous?.leaseUntil &&
    Date.parse(previous.leaseUntil) > Date.parse(options.now) &&
    previous.status === "running"
  )
    throw new Error("This run is still working. Wait for its checkpoint before resuming.");
  const retained = cells.map((cell) => {
    const old = previous?.cells.find(
      (item) => item.id === cell.id && item.fingerprint === cell.fingerprint,
    );
    return old && isFinishedCell(old.status) && !evidenceMissing(old, options.schema)
      ? old
      : { ...cell, attempts: old?.attempts ?? 0 };
  });
  return {
    id: previous?.id ?? options.id,
    actorId: options.actorId,
    connection: options.connection,
    consentRevision: options.consentRevision,
    revision: options.revision,
    tables: cells.filter((cell) => cell.check === "grain").map((cell) => cell.table!),
    cells: retained,
    status: retained.every((cell) => cell.status !== "pending") ? "completed" : "queued",
    updatedAt: options.now,
  };
}
/** A cell left "running" by a run that is not (cancelled, paused, interrupted) waits to run again. */
export function settledCells(cells: readonly RunCell[]): RunCell[] {
  return cells.map((cell) =>
    cell.status === "running" ? { ...cell, status: "pending" as const } : cell,
  );
}
/**
 * What members see of a run. With the draft's schema, `stale` says a finished
 * check's evidence is gone (the schema was re-read), so the run's results no
 * longer stand and it must run again.
 */
export function runProgress(state: RunState, schema?: DiscoveredSchema) {
  const interrupted =
    (state.status === "running" &&
      (!state.leaseUntil || Date.parse(state.leaseUntil) <= Date.now())) ||
    (state.status === "queued" && Date.parse(state.updatedAt) + RUN_LIMITS.leaseMs <= Date.now());
  const live = state.status === "running" && !interrupted;
  const stale = schema ? state.cells.some((cell) => evidenceMissing(cell, schema)) : false;
  const cells = (live ? state.cells : settledCells(state.cells)).map(
    ({ id, check, table, status, attempts, reason, finishedAt }) => ({
      id,
      check,
      table,
      status,
      attempts,
      reason,
      finishedAt,
    }),
  );
  return {
    id: state.id,
    status: interrupted ? ("paused" as const) : state.status,
    stale,
    reason: interrupted
      ? "The server stopped before its next checkpoint. Resume to continue safely."
      : stale && state.status === "completed"
        ? "The schema was re-read after these checks ran, so their results are gone. Run the checks again."
        : state.reason,
    updatedAt: state.updatedAt,
    retryAfter: state.retryAfter,
    coverage: {
      total: cells.length,
      finished: cells.filter((cell) => isFinishedCell(cell.status)).length,
      observed: cells.filter((cell) => cell.status === "observed").length,
      passed: cells.filter((cell) => cell.status === "passed").length,
      findings: cells.filter((cell) => cell.status === "finding").length,
      skipped: cells.filter((cell) => cell.status === "skipped").length,
    },
    cells,
  };
}
