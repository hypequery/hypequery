import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  evidenceMissing,
  reconcileRun,
  runProgress,
  stableHash,
  type RunCell,
  type RunState,
} from "./state";

/** A fresh discovery: what a schema re-read stores, with none of the run's evidence. */
const discovered = { database: "analytics", tables: [], truncated: false } as DiscoveredSchema;
const checked = {
  ...discovered,
  grainChecks: [{ table: "orders" }],
} as unknown as DiscoveredSchema;
const options = {
  id: "run",
  actorId: "actor",
  connection: "connection",
  consentRevision: 1,
  revision: 2,
  now: "2026-10-26T00:00:00Z",
  schema: checked,
};
const cell: RunCell = {
  id: "grain:orders",
  check: "grain",
  table: "orders",
  fingerprint: "scope-a",
  status: "pending",
  attempts: 0,
  entryIds: [],
};
const previous = (patch: Partial<RunState> = {}): RunState => ({
  ...options,
  tables: ["orders"],
  updatedAt: options.now,
  status: "paused",
  cells: [{ ...cell, status: "observed", attempts: 1, entryIds: ["proof"] }],
  ...patch,
});

describe("checkpoint reconciliation", () => {
  it("retains finished evidence only for the matching scope", () => {
    const retained = reconcileRun(previous(), [cell], options);
    expect(retained.cells[0]).toMatchObject({ status: "observed", entryIds: ["proof"] });
    expect(retained.status).toBe("completed");
    const changed = reconcileRun(previous(), [{ ...cell, fingerprint: "scope-b" }], options);
    expect(changed.cells[0]).toMatchObject({ status: "pending", entryIds: [], attempts: 0 });
    expect(changed.status).toBe("queued");
  });
  it("rejects resume while a worker still owns a live lease", () => {
    expect(() =>
      reconcileRun(
        previous({ status: "running", leaseUntil: "2026-10-26T00:01:00Z" }),
        [cell],
        options,
      ),
    ).toThrow("still working");
    expect(
      reconcileRun(
        previous({
          status: "running",
          leaseUntil: "2026-10-25T23:59:00Z",
          cells: [{ ...cell, status: "running", attempts: 1 }],
        }),
        [cell],
        options,
      ).cells[0],
    ).toMatchObject({ status: "pending", attempts: 1 });
  });
  it("reports observations separately from passes and excludes proof identifiers", () => {
    const progress = runProgress(previous());
    expect(progress.coverage).toMatchObject({ observed: 1, passed: 0, finished: 1 });
    expect(progress.cells[0]).not.toHaveProperty("entryIds");
  });
  it("runs a finished check again once a schema re-read wiped its evidence", () => {
    // Same sources and model, so the fingerprint still matches; the evidence is gone.
    const rerun = reconcileRun(previous(), [cell], { ...options, schema: discovered });
    expect(rerun.cells[0]).toMatchObject({ status: "pending", entryIds: [] });
    expect(rerun.status).toBe("queued");
    // Skipped checks wrote nothing that could go missing.
    const skipped = previous({ cells: [{ ...cell, status: "skipped", attempts: 1 }] });
    expect(reconcileRun(skipped, [cell], { ...options, schema: discovered }).status).toBe(
      "completed",
    );
  });
  it("reports a completed run whose evidence is gone as stale", () => {
    const completed = previous({ status: "completed" });
    expect(runProgress(completed, checked).stale).toBe(false);
    const stale = runProgress(completed, discovered);
    expect(stale.stale).toBe(true);
    expect(stale.reason).toMatch(/re-read/);
    expect(runProgress(completed).stale).toBe(false);
  });
  it("knows where each check keeps its evidence", () => {
    const finished = (check: RunCell["check"], table?: string) => ({
      check,
      table,
      status: "observed" as const,
    });
    expect(evidenceMissing(finished("grain", "orders"), checked)).toBe(false);
    expect(evidenceMissing(finished("grain", "customers"), checked)).toBe(true);
    for (const check of ["semantics", "measures", "history", "joins"] as const)
      expect(evidenceMissing(finished(check), discovered)).toBe(true);
    expect(evidenceMissing(finished("anchor"), discovered)).toBe(false);
    expect(evidenceMissing({ ...finished("joins"), status: "pending" }, discovered)).toBe(false);
  });
  it("shows the cell of a run that is no longer working as pending, not running", () => {
    const working = { ...cell, status: "running" as const, attempts: 1 };
    const cancelled = runProgress(previous({ status: "cancelled", cells: [working] }));
    expect(cancelled.cells[0]!.status).toBe("pending");
    const interrupted = runProgress(
      previous({ status: "running", leaseUntil: "2000-01-01T00:00:00Z", cells: [working] }),
    );
    expect(interrupted.cells[0]!.status).toBe("pending");
    const live = runProgress(
      previous({ status: "running", leaseUntil: "2999-01-01T00:00:00Z", cells: [working] }),
    );
    expect(live.cells[0]!.status).toBe("running");
  });
  it("hashes object snapshots independently of stored JSON key order", () => {
    expect(stableHash({ a: 1, b: { x: 2, y: 3 } })).toBe(stableHash({ b: { y: 3, x: 2 }, a: 1 }));
  });
});

it("projects expired worker and queued scheduling leases as resumable pauses", () => {
  expect(
    runProgress(previous({ status: "running", leaseUntil: "2000-01-01T00:00:00Z" })).status,
  ).toBe("paused");
  expect(
    runProgress(previous({ status: "queued", updatedAt: "2000-01-01T00:00:00Z" })).status,
  ).toBe("paused");
});
