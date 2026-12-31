import { describe, expect, it } from "vitest";

import {
  DEFAULT_RETENTION,
  isRetentionDays,
  RETENTION_KEYS,
  RETENTION_PERIODS,
  retentionDays,
  shortenedPeriods,
} from "./periods";

describe("retention periods", () => {
  it("keeps today's defaults for an organisation that has set nothing", () => {
    expect(RETENTION_KEYS.map((key) => retentionDays(DEFAULT_RETENTION, key))).toEqual([
      7, 90, 400,
    ]);
  });

  it("has every default inside its own range, and every period listed", () => {
    expect([...RETENTION_KEYS].sort()).toEqual(Object.keys(RETENTION_PERIODS).sort());
    for (const key of RETENTION_KEYS)
      expect(isRetentionDays(key, RETENTION_PERIODS[key].defaultDays)).toBe(true);
  });

  it.each([0, -1, 366, 1.5, Number.NaN])("reads a stored %s as the default", (stored) => {
    expect(retentionDays({ ...DEFAULT_RETENTION, requestLogs: stored }, "requestLogs")).toBe(7);
  });

  it("knows a shorter period from a longer one, defaults included", () => {
    const long = { requestLogs: 30, chats: 30, auditLog: null };
    expect(shortenedPeriods(long, { requestLogs: 60, auditLog: 500 })).toEqual([]);
    expect(shortenedPeriods(long, { requestLogs: null, chats: null })).toEqual(["requestLogs"]);
    expect(shortenedPeriods(long, { chats: 10, auditLog: 90 })).toEqual(["chats", "auditLog"]);
  });
});
