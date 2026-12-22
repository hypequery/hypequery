import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { verifyMeasures, MEASURE_CHECK_LIMITS } from "./measure-checks";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
const creds = {
  host: "https://customer.example:8443",
  username: "reader",
  password: "secret",
  database: "analytics",
};
const schema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      engine: "MergeTree",
      partitionKey: "period",
      supported: true,
      comment: "",
      columns: [],
    },
  ],
};
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
    },
  ],
} as unknown as ProtocolDeploymentContract;
const profile = (level: number) =>
  `${level}\t1\t1\t25\tthrow\t8\t4294967296\t20000\t67108864\tthrow\n`;
beforeEach(() => mocks.query.mockReset());
describe("bounded verification transport", () => {
  it("uses physical scan/join/group throw limits and one absolute deadline", async () => {
    mocks.query.mockResolvedValueOnce(profile(2)).mockResolvedValue(
      JSON.stringify({
        primary_value: "3",
        secondary_value: "3",
        primary_rows: "2",
        secondary_rows: "2",
        populated: "2",
        parts: 2,
      }),
    );
    expect(
      (await verifyMeasures(creds, mocks.query, schema, contract)).every(
        (check) => check.outcome === "passed",
      ),
    ).toBe(true);
    const options = mocks.query.mock.calls[1]![2];
    expect(options).toMatchObject({
      maxBytes: MEASURE_CHECK_LIMITS.resultBytes,
      timeoutMs: MEASURE_CHECK_LIMITS.timeoutMs,
      settings: {
        readonly: 2,
        cancel_http_readonly_queries_on_client_close: 1,
        max_rows_to_read: MEASURE_CHECK_LIMITS.rows,
        max_bytes_to_read: MEASURE_CHECK_LIMITS.bytes,
        read_overflow_mode: "throw",
        join_overflow_mode: "throw",
        group_by_overflow_mode: "throw",
        result_overflow_mode: "throw",
        timeout_overflow_mode: "throw",
      },
    });
    expect(mocks.query.mock.calls[0]![2].deadlineMs).toBe(options.deadlineMs);
    expect(mocks.query.mock.calls[2]![2].deadlineMs).toBe(options.deadlineMs);
    // A plain MergeTree read: no FINAL, so the usual cap.
    for (const [, sql, call] of mocks.query.mock.calls.slice(1)) {
      expect(sql).not.toMatch(/(?<![\w`])FINAL(?![\w`])/);
      expect(call.settings.max_memory_usage).toBe(128 * 1024 ** 2);
    }
  });
  it("runs readonly=1 checks under the profile's own limits, without per-query settings", async () => {
    mocks.query.mockResolvedValueOnce(profile(1)).mockResolvedValue(
      JSON.stringify({
        primary_value: "3",
        secondary_value: "3",
        primary_rows: "2",
        secondary_rows: "2",
        populated: "2",
        parts: 2,
      }),
    );
    expect(
      (await verifyMeasures(creds, mocks.query, schema, contract)).every(
        (check) => check.outcome === "passed",
      ),
    ).toBe(true);
    expect(mocks.query.mock.calls[1]![2].settings).toBeUndefined();
  });
  it("makes an unbounded readonly=1 profile confirmable and an unreadable one unverified, without scanning", async () => {
    mocks.query.mockResolvedValue("1\t0\t1\t0\tbreak\t0\t0\t0\t0\tbreak\n");
    const unbounded = await verifyMeasures(creds, mocks.query, schema, contract);
    expect(
      unbounded.every((check) => check.outcome === "skipped" && check.coverage === "profile"),
    ).toBe(true);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    mocks.query.mockReset().mockResolvedValue("invalid");
    const unreadable = await verifyMeasures(creds, mocks.query, schema, contract);
    expect(unreadable.every((check) => check.outcome === "skipped" && !check.coverage)).toBe(true);
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
});
