import { describe, expect, it, vi } from "vitest";

import { CAPACITY_QUERY, runCapacityCheck, type CapacitySqlClient } from "./capacity.js";

function fakeSql(stores: Record<string, unknown>[]) {
  const updates: unknown[][] = [];
  const sql: CapacitySqlClient = {
    query: vi.fn(async (text: string, values?: readonly unknown[]) => {
      if (text.includes("UPDATE")) updates.push([...(values ?? [])]);
      return { rows: text.includes("SELECT") ? stores : [] };
    }) as CapacitySqlClient["query"],
  };
  return { sql, updates };
}

const store = (id: string, status = "open") => ({
  id,
  status,
  max_databases: 1000,
  max_tables: "5000",
  max_bytes: "1000000",
});
const now = new Date("2026-11-23T00:00:00Z");

describe("runCapacityCheck", () => {
  it("records counts and logs info under 80%", async () => {
    const { sql, updates } = fakeSql([store("s1")]);
    const log = vi.fn();
    const queryStore = vi.fn(async () => [{ databases: "10", tables: 20, bytes: "1000" }]);
    const [result] = await runCapacityCheck({ sql, queryStore, log, now: () => now });
    expect(queryStore).toHaveBeenCalledWith("s1", CAPACITY_QUERY);
    expect(updates).toEqual([["s1", 10, 20, 1000, now, "open"]]);
    expect(result!.status).toBe("open");
    expect(log).toHaveBeenCalledWith(
      "info",
      expect.any(String),
      expect.objectContaining({ event: "upload_store.capacity", storeId: "s1", maxRatio: 0.01 }),
    );
  });

  it("warns at 80% of any cap without closing the store", async () => {
    const { sql, updates } = fakeSql([store("s1")]);
    const log = vi.fn();
    await runCapacityCheck({
      sql,
      queryStore: async () => [{ databases: 1, tables: 4000, bytes: 0 }],
      log,
    });
    expect(updates[0]![5]).toBe("open");
    expect(log.mock.calls[0]![0]).toBe("warn");
    expect(log.mock.calls[0]![2]).toMatchObject({ tableRatio: 0.8 });
  });

  it("marks the store full at 95% and logs an error", async () => {
    const { sql, updates } = fakeSql([store("s1")]);
    const log = vi.fn();
    await runCapacityCheck({
      sql,
      queryStore: async () => [{ databases: 0, tables: 0, bytes: 960000 }],
      log,
    });
    expect(updates[0]![5]).toBe("full");
    expect(log.mock.calls[0]![0]).toBe("error");
  });

  it("keeps a full store full between 80% and 95%, reopens it below 80%", async () => {
    const between = fakeSql([store("s1", "full")]);
    await runCapacityCheck({
      sql: between.sql,
      queryStore: async () => [{ databases: 850 }],
      log: vi.fn(),
    });
    expect(between.updates[0]![5]).toBe("full");
    const below = fakeSql([store("s1", "full")]);
    await runCapacityCheck({
      sql: below.sql,
      queryStore: async () => [{ databases: 100 }],
      log: vi.fn(),
    });
    expect(below.updates[0]![5]).toBe("open");
  });

  it("skips and logs a store that can't be reached, and checks the rest", async () => {
    const { sql, updates } = fakeSql([store("s1"), store("s2")]);
    const log = vi.fn();
    const queryStore = vi.fn(async (id: string) => {
      if (id === "s1") throw new Error("timeout");
      return [{ databases: 1, tables: 1, bytes: 1 }];
    });
    const results = await runCapacityCheck({ sql, queryStore, log });
    expect(results.map((r) => r.storeId)).toEqual(["s2"]);
    expect(updates.map((u) => u[0])).toEqual(["s2"]);
    expect(log.mock.calls[0]![2]).toMatchObject({
      event: "upload_store.capacity_check_failed",
      storeId: "s1",
    });
  });

  it("counts only up_ databases with an escaped underscore", () => {
    expect(CAPACITY_QUERY).toContain("LIKE 'up\\\\_%'");
    expect(CAPACITY_QUERY).toContain("WHERE active");
  });
});
