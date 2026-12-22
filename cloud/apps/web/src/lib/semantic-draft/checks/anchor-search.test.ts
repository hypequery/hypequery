import { describe, expect, it, vi } from "vitest";
import { anchorQueries, searchAnchor, anchorFingerprint, ANCHOR_LIMITS } from "./anchor-search";
import { contract, anchor, binding } from "./anchor-search.fixture";
const run = (values: unknown[]) =>
  vi.fn().mockImplementation(async () => ({
    ok: true,
    rows: [{ revenue: values[0], net: values.shift() }],
  }));
describe("bounded anchor comparisons", () => {
  it("binds exact timestamp bounds and schedules singles before compatible pairs without changing the model", () => {
    const before = JSON.stringify(contract),
      planned = anchorQueries(contract, anchor, binding);
    expect(planned.variants).toHaveLength(6);
    expect(planned.variants.map((item) => item.changes.length)).toEqual([1, 1, 1, 2, 2, 2]);
    expect(planned.baseline).toMatchObject({
      measures: ["revenue"],
      filters: [
        { operator: "gte", left: { name: "created_period" }, right: { value: binding.from } },
        { operator: "lt", right: { value: binding.to } },
      ],
    });
    expect(planned.variants[1]?.query.measures).toEqual(["net"]);
    expect(JSON.stringify(contract)).toBe(before);
  });
  it("accepts exact sub-millisecond periods and refuses reversed or excessive-precision instants", () => {
    const from = "2026-10-01T02:00:00.123456789+02:00";
    const to = "2026-10-01T00:00:00.123456790Z";
    expect(
      anchorQueries(contract, anchor, { ...binding, from, to }).baseline.filters,
    ).toBeDefined();
    expect(() => anchorQueries(contract, anchor, { ...binding, from: to, to: from })).toThrow();
    expect(() =>
      anchorQueries(contract, anchor, { ...binding, from: "2026-10-01T00:00:00.1234567890Z" }),
    ).toThrow();
  });
  it("never guesses missing anchors/periods/sources or accepts unknown semantic fields and raw SQL", () => {
    for (const patch of [{ metric: "" }, { value: "$100" }, { period: "" }, { source: "" }])
      expect(() => anchorQueries(contract, { ...anchor, ...patch }, binding)).toThrow();
    for (const patch of [
      { sourceTable: "other" },
      { measure: "sum(amount)" },
      { timeField: "status" },
      { from: binding.to },
      { alternatives: [{ kind: "filter", field: "missing", value: "x" }] },
      { rawSql: "SELECT1" },
    ])
      expect(() => anchorQueries(contract, anchor, { ...binding, ...patch })).toThrow();
  });
  it("records measured deltas, retains a matching alternative as a proposal, and leaves mismatch explicit", async () => {
    const runQuery = run([120, 100, 110, 130, 95, 101, 90]);
    const report = await searchAnchor({
      contract,
      anchor,
      binding,
      releaseIdentity: "release",
      runQuery,
    });
    expect(report.outcome).toBe("mismatch");
    expect(report.baseline.delta).toBe(20);
    expect(report.variants[0]).toMatchObject({ value: 100, delta: 0, withinTolerance: true });
    expect(report.variants[4]).toMatchObject({ value: 101, withinTolerance: true });
    expect(report).not.toHaveProperty("applied");
    expect(runQuery).toHaveBeenCalledTimes(7);
  });
  it("does not search after a match and does not treat missing/null/boolean/non-scalar data as a zero match", async () => {
    const runQuery = run([100]);
    expect(
      (await searchAnchor({ contract, anchor, binding, releaseIdentity: "r", runQuery })).outcome,
    ).toBe("matched");
    expect(runQuery).toHaveBeenCalledOnce();
    for (const value of [null, undefined, false, "", Infinity, "NaN"]) {
      const query = run([value]);
      const result = await searchAnchor({
        contract,
        anchor: { ...anchor, value: "0" },
        binding,
        releaseIdentity: "r",
        runQuery: query,
      });
      expect(result.outcome).toBe("skipped");
      expect(query).toHaveBeenCalledOnce();
    }
  });
  it("refusals stay skipped; deadline suppresses remaining queries; never exceeds variant budget", async () => {
    let clock = 0;
    const runQuery = vi.fn(async () => {
      clock += ANCHOR_LIMITS.deadlineMs;
      return { ok: true as const, rows: [{ revenue: 120 }] };
    });
    const report = await searchAnchor({
      contract,
      anchor,
      binding,
      releaseIdentity: "r",
      runQuery,
      now: () => clock,
    });
    expect(runQuery).toHaveBeenCalledOnce();
    expect(report.truncated).toBe(true);
    expect(report.variants.every((item) => item.status === "skipped")).toBe(true);
    expect(
      anchorQueries(contract, anchor, {
        ...binding,
        alternatives: Array.from({ length: 8 }, (_, i) => ({
          kind: "filter",
          field: "status_choice",
          value: String(i),
        })),
      }).variants.length,
    ).toBeLessThanOrEqual(40);
    expect(
      (
        await searchAnchor({
          contract,
          anchor,
          binding,
          releaseIdentity: "r",
          runQuery: async () => ({ ok: false, status: 403, message: "Private details" }),
        })
      ).baseline.reason,
    ).toBe("Semantic query refused (403).");
  });
});

it("keeps anchor evidence current across JSON object-key reordering", () => {
  const reorder = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(reorder)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, item]) => [key, reorder(item)]),
          )
        : value;
  const reordered = reorder(contract) as typeof contract;
  expect(anchorFingerprint(reordered, reorder(anchor) as typeof anchor)).toBe(
    anchorFingerprint(contract, anchor),
  );
});
