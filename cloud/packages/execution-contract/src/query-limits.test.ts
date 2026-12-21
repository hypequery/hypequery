import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUERY_LIMITS,
  executionDeadlineMs,
  isMaxQuerySeconds,
  maxExecutionSecondsFor,
} from "./query-limits.js";

describe("maximum query time", () => {
  it("accepts whole seconds from 30 to 300 only", () => {
    for (const ok of [30, 60, 300]) expect(isMaxQuerySeconds(ok)).toBe(true);
    for (const bad of [29, 301, 45.5, "60", null, undefined, Number.NaN]) {
      expect(isMaxQuerySeconds(bad)).toBe(false);
    }
  });

  it("is today's 30 s deadline when the connection sets none", () => {
    expect(executionDeadlineMs(null)).toBe(30_000);
    expect(executionDeadlineMs(undefined)).toBe(30_000);
    // A value the database should never hold falls back to the default.
    expect(executionDeadlineMs(900)).toBe(30_000);
    // And ClickHouse stops at today's 25 s inside it.
    expect(maxExecutionSecondsFor(30_000)).toBe(DEFAULT_QUERY_LIMITS.maxExecutionSeconds);
  });

  it("follows the connection's limit, with ClickHouse stopping 5 s inside it", () => {
    expect(executionDeadlineMs(120)).toBe(120_000);
    expect(maxExecutionSecondsFor(120_000)).toBe(115);
    expect(maxExecutionSecondsFor(300_000)).toBe(295);
  });

  it("lets a request lengthen the deadline, never shorten it", () => {
    expect(executionDeadlineMs(null, 120_000)).toBe(120_000);
    expect(executionDeadlineMs(300, 120_000)).toBe(300_000);
    expect(executionDeadlineMs(60, 5_000)).toBe(60_000);
    // Past the envelope's ceiling, the request's value is ignored.
    expect(executionDeadlineMs(null, 600_000)).toBe(30_000);
  });
});
