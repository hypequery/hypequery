import { describe, expect, it, vi } from "vitest";
import { DEFAULT_QUERY_LIMITS } from "./query-limits";

import {
  isHostedUploadReader,
  unboundedChecksReason,
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  readonlyAccessReport,
  readonlyLevelSummary,
  readonlyRisks,
  type ClickHouseAccessProfile,
} from "./access-profile";

// Rows as ClickHouse 26.9 returns them for ACCESS_PROFILE_QUERY.
const DEFAULT_READONLY_1 = "1\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow\n";
const COMPLETE_READONLY_1 = "1\ttrue\ttrue\t25\tthrow\t8\t4294967296\t20000\t67108864\tthrow\n";

function profile(overrides: Partial<ClickHouseAccessProfile> = {}): ClickHouseAccessProfile {
  return { ...parseAccessProfile(COMPLETE_READONLY_1)!, ...overrides };
}

describe("parseAccessProfile", () => {
  it("reads the settings the probe returns", () => {
    expect(parseAccessProfile(DEFAULT_READONLY_1)).toEqual({
      readonly: 1,
      cancelOnClientClose: false,
      quote64BitIntegers: false,
      maxExecutionTime: 0,
      timeoutOverflowMode: "throw",
      maxThreads: 4,
      maxMemoryUsage: 0,
      maxResultRows: 0,
      maxResultBytes: 0,
      resultOverflowMode: "throw",
    });
  });

  it("accepts booleans as 0/1, as older ClickHouse versions print them", () => {
    expect(parseAccessProfile("2\t1\t0\t0\tthrow\t4\t0\t0\t0\tthrow")).toMatchObject({
      readonly: 2,
      cancelOnClientClose: true,
      quote64BitIntegers: false,
    });
  });

  it.each([
    ["the old SELECT 1 answer", "1\n"],
    ["an unknown readonly level", "3\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow"],
    ["a non-numeric limit", "1\tfalse\tfalse\tauto\tthrow\t4\t0\t0\t0\tthrow"],
    ["HTML from a proxy", "<html>Bad gateway</html>"],
  ])("rejects %s", (_label, body) => {
    expect(parseAccessProfile(body)).toBeNull();
  });

  it("reads every setting it parses, and changes none", () => {
    expect(ACCESS_PROFILE_QUERY).toMatch(/^SELECT toString\(getSetting\('readonly'\)\)/);
    expect(ACCESS_PROFILE_QUERY).not.toMatch(/SETTINGS|SET /);
    expect(ACCESS_PROFILE_QUERY.match(/getSetting/g)).toHaveLength(10);
  });
});

describe("readonlyRisks", () => {
  it.each([0, 2] as const)(
    "finds nothing for readonly = %i, whose limits the app sets",
    (level) => {
      expect(
        readonlyRisks({ ...parseAccessProfile(DEFAULT_READONLY_1)!, readonly: level }),
      ).toEqual([]);
    },
  );

  it("lists every protection a default readonly = 1 user lacks", () => {
    expect(readonlyRisks(parseAccessProfile(DEFAULT_READONLY_1)!).map((risk) => risk.id)).toEqual([
      "cancellation",
      "precision",
      "time-limit",
      "memory-limit",
      "result-limit",
    ]);
  });

  it("finds nothing when the profile already enforces the app's limits", () => {
    expect(readonlyRisks(profile())).toEqual([]);
  });

  it("accepts limits stricter than the app's", () => {
    expect(
      readonlyRisks(profile({ maxExecutionTime: 5, maxMemoryUsage: 1024 ** 3, maxThreads: 2 })),
    ).toEqual([]);
  });

  it.each([
    ["a looser time limit", { maxExecutionTime: 60 }, "time-limit"],
    ["a time limit that returns partial results", { timeoutOverflowMode: "break" }, "time-limit"],
    ["no memory limit", { maxMemoryUsage: 0 }, "memory-limit"],
    ["more threads than the app allows", { maxThreads: 64 }, "thread-limit"],
    ["truncated results", { resultOverflowMode: "break" }, "result-limit"],
    ["no result byte limit", { maxResultBytes: 0 }, "result-limit"],
    ["a row limit below one page", { maxResultRows: 5_000 }, "page-size"],
  ] as const)("flags %s", (_label, overrides, id) => {
    expect(readonlyRisks(profile(overrides)).map((risk) => risk.id)).toEqual([id]);
  });
});

describe("readonlyAccessReport", () => {
  it("recommends readonly = 2 with the app's limits as MAX constraints", () => {
    const report = readonlyAccessReport(profile({ cancelOnClientClose: false }), "reader");

    expect(report.readonly).toBe(1);
    expect(report.profileFix).toBe(
      [
        "CREATE SETTINGS PROFILE hypequery_cloud SETTINGS",
        [
          "readonly = 2",
          `max_execution_time = ${DEFAULT_QUERY_LIMITS.maxExecutionSeconds} MAX ${DEFAULT_QUERY_LIMITS.maxExecutionSeconds}`,
          "timeout_overflow_mode = 'throw'",
          `max_memory_usage = ${DEFAULT_QUERY_LIMITS.maxMemoryBytes} MAX ${DEFAULT_QUERY_LIMITS.maxMemoryBytes}`,
          `max_threads = ${DEFAULT_QUERY_LIMITS.maxThreads} MAX ${DEFAULT_QUERY_LIMITS.maxThreads}`,
          `max_result_rows = ${DEFAULT_QUERY_LIMITS.maxResultRows} MAX ${DEFAULT_QUERY_LIMITS.maxResultRows}`,
          `max_result_bytes = ${DEFAULT_QUERY_LIMITS.maxResultBytes} MAX ${DEFAULT_QUERY_LIMITS.maxResultBytes}`,
          "result_overflow_mode = 'throw'",
          "cancel_http_readonly_queries_on_client_close = 1",
          "output_format_json_quote_64bit_integers = 1",
        ]
          .map((line) => `    ${line}`)
          .join(",\n"),
        "TO reader;",
      ].join("\n"),
    );
  });

  it("explains each readonly level in one line", () => {
    expect(readonlyLevelSummary(2)).toMatch(/Recommended/);
    expect(readonlyLevelSummary(1)).toMatch(/refuses hypequery's per-query limits/);
    expect(readonlyLevelSummary(0)).toMatch(/can write/);
  });

  it("quotes a username that is not a plain identifier", () => {
    const report = readonlyAccessReport(parseAccessProfile(DEFAULT_READONLY_1)!, "ana`lytics-ro");

    expect(report.profileFix).toMatch(/TO `ana``lytics-ro`;$/);
  });

  it("escapes backslashes before quoting a username in the profile fix", () => {
    const report = readonlyAccessReport(parseAccessProfile(DEFAULT_READONLY_1)!, "reader\\");
    expect(report.profileFix?.endsWith("TO `reader\\\\`;")).toBe(true);
  });

  it("has no fix when nothing is at risk", () => {
    expect(readonlyAccessReport(profile({ readonly: 2 }), "reader")).toEqual({
      readonly: 2,
      risks: [],
      profileFix: null,
    });
  });
});

describe("unbounded checks on a hosted upload reader", () => {
  const reader = {
    database: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
    username: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
    hostedUpload: true,
  };
  it("is hypequery's to fix: no Settings → Connection, no profile to apply", () => {
    expect(isHostedUploadReader(reader)).toBe(true);
    expect(isHostedUploadReader({ database: "analytics", username: "reader" })).toBe(false);
    const hosted = unboundedChecksReason(reader);
    expect(hosted).not.toMatch(/Settings|profile/);
    expect(unboundedChecksReason({ database: "analytics", username: "reader" })).toMatch(
      /Settings → Connection/,
    );
  });
});

describe("checks on the hosted upload store", () => {
  it("always run on an upload reader, even if its profile lost its limits", () => {
    const reader = {
      database: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
      username: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
      hostedUpload: true,
    };
    const unlimited = parseAccessProfile(
      ["1", "0", "0", "0", "throw", "0", "0", "0", "0", "throw"].join("\t"),
    )!;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(checkQueryBounds(unlimited, reader)).toEqual({ kind: "profile" });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(checkQueryBounds(unlimited, { database: "analytics", username: "reader" }).kind).toBe(
      "unbounded",
    );
  });

  it("never exempts a customer's own connection that only looks like an upload reader", () => {
    const lookalike = {
      database: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
      username: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
    };
    const unlimited = parseAccessProfile(
      ["1", "0", "0", "0", "throw", "0", "0", "0", "0", "throw"].join("\t"),
    )!;
    expect(isHostedUploadReader(lookalike)).toBe(false);
    expect(checkQueryBounds(unlimited, lookalike).kind).toBe("unbounded");
    expect(checkQueryBounds(unlimited, { ...lookalike, hostedUpload: false }).kind).toBe(
      "unbounded",
    );
  });
});

describe("consent to run checks without limits", () => {
  it("lets checks run on a member's own unlimited user, once an Owner or Admin agreed", () => {
    const unlimited = parseAccessProfile(
      ["1", "0", "0", "0", "throw", "0", "0", "0", "0", "throw"].join("\t"),
    )!;
    const target = { database: "analytics", username: "reader" };
    expect(checkQueryBounds(unlimited, target).kind).toBe("unbounded");
    expect(checkQueryBounds(unlimited, { ...target, unboundedChecksConsent: true })).toEqual({
      kind: "profile",
    });
  });
});
