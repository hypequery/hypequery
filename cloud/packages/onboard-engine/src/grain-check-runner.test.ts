import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
import { verifyGrainChecks } from "./grain-check-runner";

import type { DiscoveredSchema } from "./introspection";
const schema: DiscoveredSchema = {
  database: "db",
  truncated: false,
  tables: [
    {
      name: "users",
      comment: "",
      supported: true,
      engine: "ReplacingMergeTree",
      engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
      sortingKey: "id",
      columns: ["id", "version"].map((name) => ({
        name,
        supported: true,
        comment: "",
        type: "UInt64",
      })),
    },
  ],
};
const credentials = {
  host: "https://db.example",
  username: "reader",
  password: "secret",
  database: "db",
};
describe("bounded grain query settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query
      .mockResolvedValue("invalid")
      .mockResolvedValueOnce("0\ttrue\ttrue\t30\tthrow\t4\t1000000\t10000\t1000000\tthrow");
  });
  it("forces readonly, physical scan caps, throw overflow and absolute deadlines", async () => {
    await verifyGrainChecks(credentials, mocks.query, schema, ["users"]);
    expect(mocks.query).toHaveBeenCalledTimes(3);
    for (const [, , options] of mocks.query.mock.calls.slice(1)) {
      expect(options.settings).toMatchObject({
        readonly: "2",
        max_rows_to_read: 100000,
        max_bytes_to_read: 67108864,
        read_overflow_mode: "throw",
        max_block_size: 8192,
      });
      expect(options.settings.max_execution_time).toBeLessThanOrEqual(1.5);
      expect(options.deadlineMs).toBeLessThanOrEqual(Date.now() + 1500);
    }
  });
  it("turns an unavailable profile into skipped checks without failing the setup flow", async () => {
    mocks.query.mockReset().mockRejectedValue(new Error("timed out"));
    const next = await verifyGrainChecks(credentials, mocks.query, schema, ["users"]);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(next.grainChecks?.every((check) => check.status === "skipped")).toBe(true);
    const options = mocks.query.mock.calls[0]?.[2];
    expect(options.deadlineMs).toBeLessThanOrEqual(Date.now() + 1500);
  });
  it("runs readonly1 checks within the profile's limits, sending no settings", async () => {
    mocks.query
      .mockReset()
      .mockResolvedValue("invalid")
      .mockResolvedValueOnce("1\t1\t1\t25\tthrow\t8\t4294967296\t20000\t67108864\tthrow");
    await verifyGrainChecks(credentials, mocks.query, schema, ["users"]);
    expect(mocks.query.mock.calls.length).toBeGreaterThan(1);
    for (const [, , options] of mocks.query.mock.calls.slice(1)) {
      expect(options.settings).toBeUndefined();
    }
  });
  it("skips readonly1 checks with one reason when the profile sets no limits", async () => {
    mocks.query.mockReset().mockResolvedValue("1\tfalse\ttrue\t0\tthrow\t0\t0\t0\t0\tthrow");
    const next = await verifyGrainChecks(credentials, mocks.query, schema, ["users"]);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(next.grainChecks?.every((check) => check.status === "skipped")).toBe(true);
    expect(JSON.stringify(next.grainChecks)).toContain("refuses hypequery's");
  });
});
