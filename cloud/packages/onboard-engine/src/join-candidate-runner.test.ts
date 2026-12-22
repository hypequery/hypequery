import { beforeEach, describe, expect, it, vi } from "vitest";
const query = vi.hoisted(() => vi.fn());
import { boundedJoinQuery, verifyJoinCandidates } from "./join-candidate-runner";
import { JOIN_CANDIDATE_LIMITS } from "./join-sql";
import type { DiscoveredSchema } from "./introspection";
const schema: DiscoveredSchema = {
  database: "db",
  truncated: false,
  tables: ["orders", "customers"].map((name) => ({
    name,
    engine: "MergeTree",
    supported: true,
    comment: "",
    columns: ["id", "customer_id"].map((name) => ({
      name,
      type: "UInt64",
      supported: true,
      comment: "",
    })),
  })),
};
const credentials = {
  host: "https://db.example",
  database: "db",
  username: "reader",
  password: "secret",
};
describe("join query caps", () => {
  beforeEach(() => {
    query
      .mockReset()
      .mockResolvedValue("invalid")
      .mockResolvedValueOnce("0\ttrue\ttrue\t30\tthrow\t4\t1000000\t10000\t1000000\tthrow");
  });
  it("applies read-only physical/set/join caps and one shared deadline to every data probe", async () => {
    await verifyJoinCandidates(credentials, query, schema, ["orders", "customers"]);
    expect(query.mock.calls.length).toBeGreaterThan(1);
    for (const [, , options] of query.mock.calls.slice(1)) {
      expect(options.settings).toMatchObject({
        readonly: 2,
        // Sized to the plan: no stored row counts, so the parent is planned at 1,000,000
        // rows and the child sample at 10,000 plus two blocks; +10% and two blocks of headroom.
        max_rows_to_read: 1_386_252,
        max_rows_to_group_by: 1_386_252,
        max_bytes_to_read: 1_386_252 * 96,
        max_bytes_before_external_group_by: 16 * 1024 ** 2,
        read_overflow_mode: "throw",
        set_overflow_mode: "throw",
        join_overflow_mode: "throw",
        do_not_merge_across_partitions_select_final: 0,
        optimize_move_to_prewhere_if_final: 0,
      });
      expect(options.deadlineMs).toBeLessThanOrEqual(Date.now() + JOIN_CANDIDATE_LIMITS.timeoutMs);
    }
  });
  it("gives a FINAL probe 512 MiB of memory and any other probe 128 MiB", async () => {
    query.mockResolvedValue("1");
    const probe = await boundedJoinQuery(credentials, query);
    await probe("SELECT count() FROM `comment_topics` FINAL", 5_000);
    await probe("SELECT count() FROM `comments`", 5_000);
    const [final, plain] = query.mock.calls.slice(1).map(([, , options]) => options.settings);
    expect(final.max_memory_usage).toBe(512 * 1024 ** 2);
    expect(plain.max_memory_usage).toBe(128 * 1024 ** 2);
  });
  it("never retries uncapped on an unavailable or unbounded access profile", async () => {
    for (const body of ["invalid", "1\tfalse\ttrue\t0\tthrow\t0\t0\t10000\t1000000\tthrow"]) {
      query.mockReset().mockResolvedValue(body);
      const report = await verifyJoinCandidates(credentials, query, schema, [
        "orders",
        "customers",
      ]);
      expect(query).toHaveBeenCalledTimes(1);
      expect(report.candidates.every((candidate) => candidate.outcome === "skipped")).toBe(true);
      expect(report.candidates[0]?.reason).toMatch(
        body === "invalid" ? /settings profile/ : /sets no time, memory or thread limits/,
      );
    }
  });
  it("runs readonly 1 probes within the profile's own limits, sending no settings", async () => {
    query
      .mockReset()
      .mockResolvedValueOnce("1\ttrue\ttrue\t25\tthrow\t4\t1000000\t20000\t1000000\tthrow")
      .mockRejectedValue(new Error("Code: 241. Memory limit exceeded"));
    const report = await verifyJoinCandidates(credentials, query, schema, ["orders", "customers"]);
    expect(query.mock.calls.length).toBeGreaterThan(1);
    for (const [, , options] of query.mock.calls.slice(1)) {
      expect(options.settings).toBeUndefined();
      expect(options.deadlineMs).toBeLessThanOrEqual(Date.now() + JOIN_CANDIDATE_LIMITS.timeoutMs);
    }
    // The real failure is recorded, not a generic "bounded query unavailable".
    expect(report.candidates[0]?.reason).toBe(
      "Code: 241. Memory limit exceeded. No relationship was established.",
    );
  });
});
