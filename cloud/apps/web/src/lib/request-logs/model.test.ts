import { describe, expect, it } from "vitest";

import { normalizeCacheStatus, summarizeRequestLogs } from "./model";

describe("request log model", () => {
  it("summarizes latency, errors, and cache hits", () => {
    expect(
      summarizeRequestLogs([
        { status: 200, durationMs: 10, cacheStatus: "hit" },
        { status: 200, durationMs: 20, cacheStatus: "miss" },
        { status: 404, durationMs: 30, cacheStatus: "not-applicable" },
        { status: 500, durationMs: 100, cacheStatus: "bypass" },
      ]),
    ).toEqual({
      requestCount: 4,
      errorRate: 0.5,
      p50DurationMs: 20,
      p95DurationMs: 100,
      cacheHitRate: 0.5,
    });
  });

  it("returns stable empty summary values", () => {
    expect(summarizeRequestLogs([])).toEqual({
      requestCount: 0,
      errorRate: 0,
      p50DurationMs: null,
      p95DurationMs: null,
      cacheHitRate: null,
    });
  });

  it("accepts only supported cache outcomes", () => {
    expect(normalizeCacheStatus(" HIT ")).toBe("hit");
    expect(normalizeCacheStatus("stale")).toBe("not-applicable");
    expect(normalizeCacheStatus(null)).toBe("not-applicable");
  });
});
