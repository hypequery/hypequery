import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { RunState } from "./state";
const mocks = vi.hoisted(() => ({
  target: vi.fn(),
  connection: vi.fn(),
  credentials: vi.fn(),
  consent: vi.fn(),
  draft: vi.fn(),
  read: vi.fn(),
  change: vi.fn(),
  commit: vi.fn(),
  produce: vi.fn(),
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: () => ({ limit: mocks.target }) }),
      }),
    }),
  },
}));
vi.mock("@/db/schema", () => ({
  projects: { organizationId: "org", protocolName: "project", id: "project" },
  member: { role: "role", organizationId: "org", userId: "user" },
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.connection,
  getStoredClickHouseConnection: mocks.credentials,
}));
vi.mock("@/lib/clickhouse/query-history-store", () => ({
  readHistoryConsent: mocks.consent,
  historyConnectionFingerprint: () => "source",
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readDraft: mocks.draft }));
vi.mock("@/lib/semantic-draft/ledger/ledger-records", () => ({ draftLedgerEntries: () => [] }));
vi.mock("./store", () => ({
  readRun: mocks.read,
  changeRun: mocks.change,
  commitRunCell: mocks.commit,
}));
vi.mock("./producer", () => ({ produceCell: mocks.produce }));
import { runBackgroundBatch } from "./worker";
let state: RunState;
beforeEach(() => {
  vi.resetAllMocks();
  state = {
    id: "run",
    status: "queued",
    actorId: "user",
    connection: "source",
    consentRevision: 1,
    revision: 2,
    tables: ["orders"],
    updatedAt: new Date().toISOString(),
    cells: [
      {
        id: "grain:orders",
        table: "orders",
        check: "grain",
        fingerprint: "f",
        status: "pending",
        attempts: 0,
        entryIds: [],
      },
    ],
  };
  mocks.read.mockImplementation(async () => state);
  mocks.change.mockImplementation(async (_env, _draft, previous, next) => {
    if (JSON.stringify(state) !== JSON.stringify(previous)) return false;
    state = next;
    return true;
  });
  mocks.target.mockResolvedValue([
    { role: "owner", organizationId: "org", project: "acme:project" },
  ]);
  mocks.connection.mockResolvedValue({ host: "host", database: "analytics", username: "reader" });
  mocks.credentials.mockResolvedValue({
    host: "host",
    database: "analytics",
    username: "reader",
    password: "secret",
  });
  mocks.consent.mockResolvedValue({ revision: 1, enabled: false });
  mocks.draft.mockResolvedValue({ revision: 2, schema: {}, contract: {} });
  mocks.produce.mockResolvedValue({ schema: {}, status: "observed", reason: "Sampled evidence" });
  mocks.commit.mockImplementation(async (_draft, _connection, previous, next) => {
    if (JSON.stringify(state) !== JSON.stringify(previous)) throw new Error("conflict");
    state = next;
  });
});
afterEach(() => vi.restoreAllMocks());
it.each(["membership", "draft", "connection", "consent", "credentials"])(
  "pauses on %s drift without running or checkpointing a producer",
  async (kind) => {
    if (kind === "membership") mocks.target.mockResolvedValue([]);
    if (kind === "draft") mocks.draft.mockResolvedValue({ revision: 3 });
    if (kind === "connection") mocks.connection.mockResolvedValue(null);
    if (kind === "consent") mocks.consent.mockResolvedValue({ revision: 2 });
    if (kind === "credentials")
      mocks.credentials.mockResolvedValue({
        host: "other",
        database: "analytics",
        username: "reader",
      });
    await runBackgroundBatch("project", "draft", "run");
    expect(state.status).toBe("paused");
    expect(state.lease).toBeUndefined();
    expect(mocks.produce).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  },
);
it("discards producer output when cancellation wins during a query", async () => {
  mocks.produce.mockImplementation(async () => {
    state = { ...state, status: "cancelled", lease: undefined };
    return { schema: {}, status: "observed" };
  });
  await runBackgroundBatch("project", "draft", "run");
  expect(state.status).toBe("cancelled");
  expect(state.revision).toBe(2);
  expect(state.cells[0]!.status).toBe("running");
});
it("checkpoints evidence then marks the run complete", async () => {
  await runBackgroundBatch("project", "draft", "run");
  expect(state.status).toBe("completed");
  expect(state.revision).toBe(3);
  expect(state.cells[0]!.status).toBe("observed");
  expect(mocks.commit).toHaveBeenCalledOnce();
});
it("pauses before starting a producer without enough remaining server budget", async () => {
  vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(14_000);
  await runBackgroundBatch("project", "draft", "run");
  expect(state.status).toBe("paused");
  expect(mocks.produce).not.toHaveBeenCalled();
});
it("skips a cell whose attempts ended the function instead of retrying it forever", async () => {
  // Three earlier batches died inside this cell: no catch ran, so only the attempt counter moved.
  state = { ...state, cells: [{ ...state.cells[0]!, attempts: 3 }] };
  await runBackgroundBatch("project", "draft", "run");
  expect(mocks.produce).not.toHaveBeenCalled();
  expect(state.cells[0]).toMatchObject({ status: "skipped", attempts: 3, entryIds: [] });
  expect(state.cells[0]!.reason).toMatch(/3 attempts could not establish evidence/);
  expect(state.status).toBe("completed");
});
it("leaves no cell running when an interrupted batch pauses", async () => {
  mocks.produce.mockRejectedValue(new Error("boom"));
  // The read after the failure fails too, so the outer handler pauses the run mid-cell.
  let reads = 0;
  mocks.read.mockImplementation(async () => {
    reads++;
    if (reads === 3) throw new Error("database unavailable");
    return state;
  });
  await runBackgroundBatch("project", "draft", "run");
  expect(state.status).toBe("paused");
  expect(state.cells[0]).toMatchObject({ status: "pending", attempts: 1 });
});
