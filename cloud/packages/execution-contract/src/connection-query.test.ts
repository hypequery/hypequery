import { describe, expect, it } from "vitest";
import {
  parseCloudConnectionQueryRequestBody,
  validateCloudConnectionQueryResponse,
} from "./connection-query.js";

const query = {
  requestId: "req-1",
  target: { projectId: "project-1" },
  sql: "SELECT 1",
  settings: { max_execution_time: 5, readonly: "2" },
  params: { table: "events" },
  maxBytes: 8_192,
  timeoutMs: 8_000,
};

describe("connection query request", () => {
  it("accepts a bounded read-only query", () => {
    expect(parseCloudConnectionQueryRequestBody(JSON.stringify(query))).toEqual(query);
  });

  it.each([
    "database",
    "user",
    "password",
    "query_id",
    "session_id",
    "role",
    "impersonate_user",
    "profile",
    "param_table",
    "Bad",
  ])("refuses the %s URL parameter as a setting", (name) => {
    expect(() =>
      parseCloudConnectionQueryRequestBody(JSON.stringify({ ...query, settings: { [name]: "x" } })),
    ).toThrow("HQ_EXEC_BODY_INVALID");
  });

  it("carries no field for a host, username or password", () => {
    for (const field of ["host", "username", "password", "credentials"]) {
      expect(() =>
        parseCloudConnectionQueryRequestBody(JSON.stringify({ ...query, [field]: "x" })),
      ).toThrow("HQ_EXEC_UNKNOWN_FIELD");
    }
  });

  it("bounds the response size and timeout", () => {
    expect(() =>
      parseCloudConnectionQueryRequestBody(JSON.stringify({ ...query, maxBytes: 64 * 1024 ** 2 })),
    ).toThrow("HQ_EXEC_BODY_INVALID");
    expect(() =>
      parseCloudConnectionQueryRequestBody(JSON.stringify({ ...query, timeoutMs: 600_000 })),
    ).toThrow("HQ_EXEC_BODY_INVALID");
  });

  it("refuses an oversized body before parsing it", () => {
    expect(() => parseCloudConnectionQueryRequestBody("x".repeat(600 * 1024))).toThrow(
      "HQ_EXEC_BODY_TOO_LARGE",
    );
  });
});

describe("connection query response", () => {
  it("passes through ClickHouse's answer and transport failures", () => {
    expect(
      validateCloudConnectionQueryResponse({
        ok: true,
        outcome: "answered",
        status: 404,
        exceptionCode: 60,
        body: "Code: 60. DB::Exception: Unknown table",
      }),
    ).toMatchObject({ outcome: "answered", exceptionCode: 60 });
    expect(
      validateCloudConnectionQueryResponse({ ok: true, outcome: "unreachable", code: "ENOTFOUND" }),
    ).toMatchObject({ outcome: "unreachable", code: "ENOTFOUND" });
    expect(validateCloudConnectionQueryResponse({ ok: false, code: "HQ_EXEC_SATURATED" })).toEqual({
      ok: false,
      code: "HQ_EXEC_SATURATED",
    });
  });

  it("refuses anything that could carry a credential back", () => {
    expect(() =>
      validateCloudConnectionQueryResponse({
        ok: true,
        outcome: "answered",
        status: 200,
        exceptionCode: null,
        body: "",
        password: "secret",
      }),
    ).toThrow("HQ_EXEC_UNKNOWN_FIELD");
  });
});
