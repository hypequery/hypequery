import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MeteringUnavailableError,
  recordBillableUsage,
  USAGE_READBACK_TIMEOUT_MS,
  USAGE_WRITE_TIMEOUT_MS,
} from "./recorder";
import type { BillableUsageInput } from "./store";

const event = {
  requestId: "request-1",
  traceId: "a".repeat(32),
  projectId: "project-1",
  transport: "rest" as const,
  completedAt: new Date("2026-10-01T00:00:00Z"),
};

const notRecorded = async () => false;

afterEach(() => vi.useRealTimers());

describe("durable usage recording", () => {
  it("replays an uncertain failed write with the same idempotency key", async () => {
    const committed = new Set<string>();
    let attempts = 0;
    const write = vi.fn(async (input: BillableUsageInput) => {
      attempts += 1;
      committed.add(input.requestId);
      if (attempts === 1) throw new Error("response lost after commit");
    });

    await recordBillableUsage(event, { write, recorded: notRecorded });
    await recordBillableUsage(event, { write, recorded: notRecorded });
    expect(write).toHaveBeenCalledTimes(3);
    expect(write.mock.calls.every(([input]) => input.requestId === event.requestId)).toBe(true);
    expect(committed.size).toBe(1);
  });

  it("reports the month only for the delivery that wrote the row, so a duplicate counts once", async () => {
    // The ledger and its month counter, as one statement keeps them.
    const rows = new Set<string>();
    let executions = 0;
    const write = vi.fn(async (input: BillableUsageInput) => {
      if (rows.has(input.requestId)) return undefined;
      rows.add(input.requestId);
      executions += 1;
      return {
        organizationId: "org-1",
        month: "2026-10-01",
        plan: "starter" as const,
        executions,
        overageExecutions: 0,
      };
    });
    await expect(
      recordBillableUsage(event, { write, recorded: notRecorded }),
    ).resolves.toMatchObject({ executions: 1 });
    // A duplicate delivery is acknowledged, but neither counted nor reported again.
    await expect(
      recordBillableUsage(event, { write, recorded: notRecorded }),
    ).resolves.toBeUndefined();
    expect(executions).toBe(1);
  });

  it("retries a timed-out write, then acknowledges the idempotent replay", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const write = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) return new Promise<void>(() => undefined);
    });
    const pending = recordBillableUsage(event, { write, recorded: notRecorded });
    await vi.advanceTimersByTimeAsync(USAGE_WRITE_TIMEOUT_MS);
    await expect(pending).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("fails closed with a redacted error when no write is confirmed", async () => {
    const write = vi.fn(async () => {
      throw new Error("password=secret");
    });
    const recorded = vi.fn(notRecorded);
    await expect(recordBillableUsage(event, { write, recorded })).rejects.toEqual(
      new MeteringUnavailableError(),
    );
    expect(write).toHaveBeenCalledTimes(2);
    expect(recorded).toHaveBeenCalledWith(event);
  });

  it("acknowledges a timed-out write the ledger shows committed, so a retry isn't billed twice", async () => {
    vi.useFakeTimers();
    const write = vi.fn(() => new Promise<void>(() => undefined));
    const recorded = vi.fn(async () => true);
    const pending = recordBillableUsage(event, { write, recorded });
    await vi.advanceTimersByTimeAsync(USAGE_WRITE_TIMEOUT_MS * 2);
    await expect(pending).resolves.toBeUndefined();
    expect(recorded).toHaveBeenCalledOnce();
  });

  it("acknowledges an earlier attempt that commits during the read-back", async () => {
    vi.useFakeTimers();
    let commit!: () => void;
    let attempts = 0;
    const write = vi.fn(() => {
      attempts += 1;
      return attempts === 1
        ? new Promise<void>((resolve) => (commit = resolve))
        : new Promise<void>(() => undefined);
    });
    const recorded = vi.fn(() => new Promise<boolean>(() => undefined));
    const pending = recordBillableUsage(event, { write, recorded });
    await vi.advanceTimersByTimeAsync(USAGE_WRITE_TIMEOUT_MS * 2);
    commit();
    await expect(pending).resolves.toBeUndefined();
  });

  it("gives up when the read-back itself can't answer in time", async () => {
    vi.useFakeTimers();
    const write = vi.fn(() => new Promise<void>(() => undefined));
    const recorded = vi.fn(() => new Promise<boolean>(() => undefined));
    const pending = recordBillableUsage(event, { write, recorded });
    const outcome = expect(pending).rejects.toEqual(new MeteringUnavailableError());
    await vi.advanceTimersByTimeAsync(USAGE_WRITE_TIMEOUT_MS * 2 + USAGE_READBACK_TIMEOUT_MS);
    await outcome;
  });
});
