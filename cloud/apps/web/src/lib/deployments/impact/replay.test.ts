import { describe, expect, it, vi } from "vitest";
import { compareReplayQueries, selectReplayQueries } from "./replay";
const query = (extra = {}) => ({
  kind: "dataset",
  dataset: "orders",
  measures: ["revenue"],
  ...extra,
});
const response = (data: unknown[]) => Response.json({ data });
describe("bounded query comparison", () => {
  it("selects at most three unique valid shapes, clamps rows/offset and preserves input", () => {
    const bodies = [
      null,
      query({ limit: 5000, offset: 1000 }),
      query({ limit: 5000, offset: 1000 }),
      query({ measures: [] }),
      query({ dimensions: ["status"] }),
      query({ dimensions: ["country"] }),
    ];
    const snapshot = JSON.stringify(bodies);
    const selected = selectReplayQueries(bodies);
    expect(selected).toHaveLength(3);
    expect(selected[0]).toMatchObject({ limit: 50, offset: 500 });
    expect(JSON.stringify(bodies)).toBe(snapshot);
  });
  it("compares canonical row values, ignores unspecified ordering and never returns values", async () => {
    const invoke = vi.fn(async (_query: unknown, side: string) =>
      side === "published"
        ? response([
            { a: 1, b: 2 },
            { a: 3, b: 4 },
          ])
        : response([
            { b: 4, a: 3 },
            { b: 2, a: 1 },
          ]),
    );
    const result = await compareReplayQueries(
      selectReplayQueries([query()]),
      invoke,
      new AbortController().signal,
    );
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result.results[0]).toMatchObject({
      outcome: "same",
      published: { status: 200, rows: 2 },
      draft: { status: 200, rows: 2 },
    });
    expect(JSON.stringify(result)).not.toContain('"data"');
  });
  it("respects explicit ordering and distinguishes failures from equal data", async () => {
    const ordered = await compareReplayQueries(
      selectReplayQueries([query({ orderBy: [{ field: "revenue", direction: "asc" }] })]),
      async (_q, side) =>
        response(
          side === "published"
            ? [{ revenue: 1 }, { revenue: 2 }]
            : [{ revenue: 2 }, { revenue: 1 }],
        ),
      new AbortController().signal,
    );
    expect(ordered.results[0]?.outcome).toBe("different");
    const refused = await compareReplayQueries(
      selectReplayQueries([query()]),
      async () => Response.json({ error: { secret: "must not return" } }, { status: 403 }),
      new AbortController().signal,
    );
    expect(refused.results[0]).toMatchObject({
      outcome: "not-compared",
      published: { status: 403, rows: null },
    });
    expect(JSON.stringify(refused)).not.toContain("secret");
  });
  it("treats rows tied on the sort key as unordered and tolerates float noise", async () => {
    const result = await compareReplayQueries(
      selectReplayQueries([query({ orderBy: [{ field: "revenue", direction: "desc" }] })]),
      async (_q, side) =>
        response(
          side === "published"
            ? [
                { status: "a", revenue: 2 },
                { status: "b", revenue: 1, share: 0.1 + 0.2 },
                { status: "c", revenue: 1, share: 0.5 },
              ]
            : [
                { status: "a", revenue: 2 },
                { status: "c", revenue: 1, share: 0.5 },
                { status: "b", revenue: 1, share: 0.3 },
              ],
        ),
      new AbortController().signal,
    );
    expect(result.results[0]?.outcome).toBe("same");
  });
  it("does not compare a full page, which can be any subset of a larger result", async () => {
    const groups = Array.from({ length: 80 }, (_, id) => ({ id }));
    const result = await compareReplayQueries(
      selectReplayQueries([query({ limit: 5000 })]),
      async (_q, side) => response(side === "published" ? groups : [...groups].reverse()),
      new AbortController().signal,
    );
    expect(result.results[0]).toMatchObject({
      outcome: "truncated",
      published: { rows: 50 },
      draft: { rows: 50 },
    });
    const own = await compareReplayQueries(
      selectReplayQueries([query({ limit: 2 })]),
      async (_q, side) => response(side === "published" ? groups.slice(0, 2) : groups.slice(2, 4)),
      new AbortController().signal,
    );
    expect(own.results[0]?.outcome).toBe("truncated");
  });
  it("bounds output rows even if an upstream response ignores its query limit", async () => {
    const result = await compareReplayQueries(
      selectReplayQueries([query()]),
      async () => response(Array.from({ length: 80 }, (_, id) => ({ id }))),
      new AbortController().signal,
    );
    expect(result.results[0]?.published.rows).toBe(50);
  });
  it("releases a hung invocation on cancellation and starts no later work", async () => {
    const controller = new AbortController();
    const invoke = vi.fn(async () => new Promise<Response>(() => {}));
    const pending = compareReplayQueries(
      selectReplayQueries([query(), query({ measures: [] })]),
      invoke,
      controller.signal,
    );
    controller.abort();
    const result = await pending;
    expect(invoke).toHaveBeenCalledOnce();
    expect(result.stopped).toBe(true);
    expect(result.results[0]?.outcome).toBe("not-compared");
  });
});

it("never executes more than three pairs even if passed a larger candidate list", async () => {
  const queries = Array.from(
    { length: 10 },
    (_, index) => selectReplayQueries([query({ limit: index + 1 })])[0]!,
  );
  const invoke = vi.fn(async () => response([]));
  const result = await compareReplayQueries(queries, invoke, new AbortController().signal);
  expect(result.selected).toBe(3);
  expect(result.results).toHaveLength(3);
  expect(invoke).toHaveBeenCalledTimes(6);
});
