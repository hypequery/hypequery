import { describe, expect, it, vi } from "vitest";

import {
  JOB_LEASE_MS,
  JOB_RETRY_MS,
  runDueJobs,
  type JobLeaseStore,
  type ScheduledJob,
} from "./scheduler";

const DAY = 24 * 60 * 60 * 1_000;
const at = new Date("2026-12-12T10:00:00.000Z");

/** The lease table's rules, in memory. */
function leases() {
  const rows = new Map<
    string,
    { nextRunAt: Date; leasedUntil: Date | null; error: string | null }
  >();
  const store: JobLeaseStore = {
    async claim(name, now, leasedUntil) {
      const row = rows.get(name);
      if (row && (row.nextRunAt > now || (row.leasedUntil && row.leasedUntil >= now))) return false;
      rows.set(name, { nextRunAt: row?.nextRunAt ?? now, leasedUntil, error: row?.error ?? null });
      return true;
    },
    async finish(name, _at, nextRunAt, error) {
      rows.set(name, { nextRunAt, leasedUntil: null, error });
    },
  };
  return { rows, store };
}

const job = (
  name: string,
  run = vi.fn(async () => undefined),
): ScheduledJob & { run: typeof run } => ({
  name,
  everyMs: DAY,
  run,
});

describe("the self-hosted scheduler", () => {
  it("runs a job it has never seen, then not again until it is due", async () => {
    const { rows, store } = leases();
    const retention = job("retention");
    expect(await runDueJobs([retention], store, { now: () => at })).toEqual(["retention"]);
    expect(rows.get("retention")).toEqual({
      nextRunAt: new Date(at.getTime() + DAY),
      leasedUntil: null,
      error: null,
    });

    const soon = new Date(at.getTime() + DAY - 1);
    expect(await runDueJobs([retention], store, { now: () => soon })).toEqual([]);
    const due = new Date(at.getTime() + DAY);
    expect(await runDueJobs([retention], store, { now: () => due })).toEqual(["retention"]);
    expect(retention.run).toHaveBeenCalledTimes(2);
  });

  it("lets one replica run a job while another holds its lease", async () => {
    const { rows, store } = leases();
    rows.set("retention", {
      nextRunAt: at,
      leasedUntil: new Date(at.getTime() + JOB_LEASE_MS),
      error: null,
    });
    const retention = job("retention");
    expect(await runDueJobs([retention], store, { now: () => at })).toEqual([]);
    // The other replica died: its lease runs out and the job is free again.
    const later = new Date(at.getTime() + JOB_LEASE_MS + 1);
    expect(await runDueJobs([retention], store, { now: () => later })).toEqual(["retention"]);
  });

  it("records a failure by name, retries within the hour and still runs the next job", async () => {
    const { rows, store } = leases();
    const log = vi.fn();
    const failing = job(
      "telemetry",
      vi.fn(async () => {
        throw new TypeError("fetch failed: https://secret.example/path");
      }),
    );
    const retention = job("retention");
    expect(await runDueJobs([failing, retention], store, { now: () => at, log })).toEqual([
      "telemetry",
      "retention",
    ]);
    expect(rows.get("telemetry")).toEqual({
      nextRunAt: new Date(at.getTime() + JOB_RETRY_MS),
      leasedUntil: null,
      error: "TypeError",
    });
    expect(JSON.stringify([...rows]) + log.mock.calls.join()).not.toContain("secret.example");
    expect(retention.run).toHaveBeenCalledOnce();
  });

  it("waits for the next tick when the database is away", async () => {
    const retention = job("retention");
    const store: JobLeaseStore = {
      claim: vi.fn(async () => {
        throw new Error("connection refused");
      }),
      finish: vi.fn(),
    };
    await expect(runDueJobs([retention], store)).resolves.toEqual([]);
    expect(retention.run).not.toHaveBeenCalled();
  });
});
