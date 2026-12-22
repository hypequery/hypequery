import { beforeEach, expect, it, vi } from "vitest";
import type { RunState } from "./state";

const mocks = vi.hoisted(() => ({ stored: null as unknown, set: vi.fn() }));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ state: mocks.stored }] }) }),
    }),
    update: () => ({
      set: (values: unknown) => {
        mocks.set(values);
        return { where: () => ({ returning: async () => [{ draftId: "draft" }] }) };
      },
    }),
  },
}));
vi.mock("@/lib/clickhouse/query-history-store", () => ({ historyConnectionFingerprint: vi.fn() }));
vi.mock("@/lib/semantic-draft/ledger/ledger-records", () => ({ draftLedgerEntries: () => [] }));
vi.mock("@/lib/semantic-draft/draft/draft-record", () => ({ writable: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  SemanticDraftConflictError: class extends Error {},
}));

import { cancelRun } from "./store";

beforeEach(() => {
  mocks.set.mockReset();
  mocks.stored = {
    id: "run",
    status: "running",
    actorId: "user",
    connection: "source",
    consentRevision: 1,
    revision: 2,
    tables: ["orders"],
    updatedAt: "2026-11-18T00:00:00Z",
    lease: "lease",
    leaseUntil: "2999-01-01T00:00:00Z",
    cells: [
      {
        id: "grain:orders",
        check: "grain",
        table: "orders",
        fingerprint: "f",
        status: "observed",
        attempts: 1,
        entryIds: ["proof"],
      },
      {
        id: "semantics:orders",
        check: "semantics",
        table: "orders",
        fingerprint: "f",
        status: "running",
        attempts: 1,
        entryIds: [],
      },
    ],
  } satisfies RunState;
});

it("cancels with finished checks kept and the interrupted one waiting to run again", async () => {
  const cancelled = await cancelRun("project", "draft", "run");
  expect(cancelled.status).toBe("cancelled");
  expect(cancelled.lease).toBeUndefined();
  expect(cancelled.cells.map((cell) => cell.status)).toEqual(["observed", "pending"]);
  expect(cancelled.cells[1]!.attempts).toBe(1);
  expect(mocks.set).toHaveBeenCalledWith({ state: cancelled });
});
