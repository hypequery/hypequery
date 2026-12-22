import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stored: [] as unknown[],
  credentials: vi.fn(),
  written: [] as unknown[],
}));

vi.mock("@/db", () => {
  const chain = (rows: () => unknown[]) => {
    const query: Record<string, unknown> = {};
    for (const method of ["from", "where", "limit", "onConflictDoUpdate"])
      query[method] = () => query;
    query.values = (value: unknown) => {
      mocks.written.push(value);
      return query;
    };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(rows()).then(resolve);
    return query;
  };
  return { db: { select: () => chain(() => mocks.stored), insert: () => chain(() => []) } };
});
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.credentials,
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({ queryClickHouse: vi.fn() }));

import { ensureCodeDraftChecks } from "./code-draft-check-store";

const input = {
  target: { project: "acme:analytics", environment: "production" },
  projectId: "project-id",
  releaseIdentity: "a".repeat(64),
  contract: { kind: "hypequery-deployment", version: 2, datasets: [] } as never,
};
const report = (status: "checked" | "unavailable") => ({
  releaseIdentity: input.releaseIdentity,
  checkedAt: "2026-11-02T12:00:00.000Z",
  status,
  reason: status === "unavailable" ? "No connection." : undefined,
  failures: [],
  unverified: [],
  passed: 1,
});

beforeEach(() => {
  mocks.stored = [];
  mocks.written = [];
  mocks.credentials.mockReset().mockResolvedValue(null);
});

describe("stored code draft checks", () => {
  it("reuses a run that checked the release", async () => {
    mocks.stored = [{ report: report("checked") }];
    await expect(ensureCodeDraftChecks(input)).resolves.toMatchObject({ status: "checked" });
    expect(mocks.credentials).not.toHaveBeenCalled();
  });

  it("runs again instead of reusing a run that couldn't check anything", async () => {
    mocks.stored = [{ report: report("unavailable") }];
    await ensureCodeDraftChecks(input);
    expect(mocks.credentials).toHaveBeenCalledOnce();
    expect(mocks.written).toHaveLength(1);
  });
});
