import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUERY_LIMITS,
  definitionFailure,
  queryLimitFailure,
  queryLimitSettings,
  valueFailure,
} from "./query-limits.js";

/** What @clickhouse/client throws, with the kind of text ClickHouse puts in it. */
function clickhouseError(code: string, type: string) {
  return Object.assign(
    new Error(`${type}: limit for query exceeded. SELECT email FROM customers WHERE token = 'x'`),
    { code, type },
  );
}

describe("query limits", () => {
  it("bounds time, threads, memory, and result size, and throws rather than truncating", () => {
    expect(queryLimitSettings(DEFAULT_QUERY_LIMITS)).toEqual({
      max_execution_time: 25,
      timeout_overflow_mode: "throw",
      max_threads: 8,
      max_memory_usage: String(4 * 1024 ** 3),
      max_result_rows: "20000",
      max_result_bytes: String(64 * 1024 ** 2),
      result_overflow_mode: "throw",
    });
  });

  it.each([
    ["159", "TIMEOUT_EXCEEDED", "HQ_EXEC_QUERY_TIME_LIMIT"],
    ["241", "MEMORY_LIMIT_EXCEEDED", "HQ_EXEC_QUERY_MEMORY_LIMIT"],
    ["396", "TOO_MANY_ROWS_OR_BYTES", "HQ_EXEC_QUERY_RESULT_LIMIT"],
  ])("claims budget-exceeded for ClickHouse %s (%s)", (code, type, mapped) => {
    const failure = queryLimitFailure(clickhouseError(code, type));

    expect(failure).toMatchObject({
      hypequerySemanticFailure: true,
      category: "budget-exceeded",
      code: mapped,
      retryable: false,
      message: "The query exceeded a resource limit.",
    });
    expect(failure?.message).not.toContain("SELECT");
  });

  it("finds the ClickHouse error when a library wraps it", () => {
    const wrapped = new Error("query failed", {
      cause: new Error("adapter", { cause: clickhouseError("241", "MEMORY_LIMIT_EXCEEDED") }),
    });

    expect(queryLimitFailure(wrapped)?.code).toBe("HQ_EXEC_QUERY_MEMORY_LIMIT");
  });

  it("leaves every other failure alone", () => {
    expect(queryLimitFailure(clickhouseError("60", "UNKNOWN_TABLE"))).toBeUndefined();
    expect(queryLimitFailure(new Error("socket hang up"))).toBeUndefined();
    expect(queryLimitFailure(undefined)).toBeUndefined();
  });

  it.each([
    ["47", "UNKNOWN_IDENTIFIER", "HQ_EXEC_UNKNOWN_COLUMN"],
    ["60", "UNKNOWN_TABLE", "HQ_EXEC_UNKNOWN_TABLE"],
    ["53", "TYPE_MISMATCH", "HQ_EXEC_TYPE_MISMATCH"],
    ["497", "ACCESS_DENIED", "HQ_EXEC_CLICKHOUSE_ACCESS_DENIED"],
  ])("names a definition failure for ClickHouse %s (%s) without its text", (code, type, mapped) => {
    const failure = definitionFailure(
      Object.assign(new Error("wrapped"), { cause: clickhouseError(code, type) }),
    );
    expect(failure).toMatchObject({
      hypequerySemanticFailure: true,
      category: "configuration-invalid",
      code: mapped,
      retryable: false,
    });
    expect(failure?.message).not.toContain("SELECT");
    expect(failure?.message).not.toContain(type);
    expect(definitionFailure(clickhouseError("159", "TIMEOUT_EXCEEDED"))).toBeUndefined();
  });

  it.each([
    ["38", "CANNOT_PARSE_DATE"],
    ["41", "CANNOT_PARSE_DATETIME"],
    ["376", "CANNOT_PARSE_UUID"],
  ])("calls ClickHouse %s (%s) the caller's value, not an executor fault", (code, type) => {
    const failure = valueFailure(
      Object.assign(new Error("wrapped"), { cause: clickhouseError(code, type) }),
    );
    expect(failure).toMatchObject({
      hypequerySemanticFailure: true,
      category: "input-invalid",
      code: "HQ_EXEC_VALUE_INVALID",
      retryable: false,
    });
    expect(failure?.message).not.toContain("SELECT");
    expect(failure?.message).not.toContain(type);
  });

  it("leaves a type mismatch to the definition failures, since the dataset causes it as often", () => {
    expect(valueFailure(clickhouseError("53", "TYPE_MISMATCH"))).toBeUndefined();
    expect(definitionFailure(clickhouseError("53", "TYPE_MISMATCH"))?.code).toBe(
      "HQ_EXEC_TYPE_MISMATCH",
    );
  });
});
