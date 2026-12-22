import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ query: vi.fn() }));
import { verifyColumnSemantics } from "./column-semantics-runner";
import {
  semanticsSchema,
  semanticsContract,
  semanticGroups,
} from "./testing/column-semantics-fixture";
const credentials = {
  host: "https://db.example",
  username: "reader",
  password: "secret",
  database: "default",
};
describe("column semantics transport limits", () => {
  beforeEach(() => mocks.query.mockReset());
  it("forces physical read limits, throw overflow and per-query deadlines", async () => {
    mocks.query
      .mockResolvedValue(semanticGroups())
      .mockResolvedValueOnce("0\ttrue\ttrue\t30\tthrow\t4\t1000000\t10000\t1000000\tthrow");
    await verifyColumnSemantics(credentials, mocks.query, semanticsSchema, semanticsContract, [
      "sales",
    ]);
    expect(mocks.query.mock.calls.length).toBeGreaterThan(1);
    for (const [, , options] of mocks.query.mock.calls.slice(1)) {
      expect(options.settings).toMatchObject({
        readonly: 2,
        max_rows_to_read: 100000,
        read_overflow_mode: "throw",
        group_by_overflow_mode: "throw",
        result_overflow_mode: "throw",
        max_block_size: 8192,
      });
      expect(options.settings.max_execution_time).toBeLessThanOrEqual(1.5);
      expect(options.deadlineMs).toBeLessThanOrEqual(Date.now() + 1500);
    }
  });
  it("reads within a readonly1 profile's limits, sending no settings", async () => {
    mocks.query
      .mockResolvedValue(semanticGroups())
      .mockResolvedValueOnce("1\t1\t1\t25\tthrow\t8\t4294967296\t20000\t67108864\tthrow");
    await verifyColumnSemantics(credentials, mocks.query, semanticsSchema, semanticsContract, [
      "sales",
    ]);
    expect(mocks.query.mock.calls.length).toBeGreaterThan(1);
    for (const [, , options] of mocks.query.mock.calls.slice(1)) {
      expect(options.settings).toBeUndefined();
    }
  });
  it("does no data reads when a readonly1 profile sets no limits", async () => {
    mocks.query.mockResolvedValue("1\tfalse\ttrue\t0\tthrow\t0\t0\t0\t0\tthrow");
    const report = await verifyColumnSemantics(
      credentials,
      mocks.query,
      semanticsSchema,
      semanticsContract,
      ["sales"],
    );
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(
      report.observations.every((cell) => cell.status === "skipped" && cell.proof === null),
    ).toBe(true);
  });
});
