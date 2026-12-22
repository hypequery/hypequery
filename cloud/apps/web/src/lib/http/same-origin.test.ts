import { describe, expect, it } from "vitest";

import { isSameOriginRequest } from "./same-origin";

describe("isSameOriginRequest", () => {
  it("accepts an exact same-origin request", () => {
    const request = new Request("https://cloud.hypequery.com/api/clickhouse/connection", {
      headers: { origin: "https://cloud.hypequery.com" },
    });

    expect(isSameOriginRequest(request, "https://cloud.hypequery.com")).toBe(true);
  });

  it("fails closed when the canonical origin is not configured", () => {
    const request = new Request("https://staging.hypequery.com/api/clickhouse/connection", {
      headers: { origin: "https://staging.hypequery.com" },
    });

    expect(isSameOriginRequest(request, "")).toBe(false);
  });

  it("rejects missing, malformed, and cross-origin values", () => {
    expect(
      isSameOriginRequest(
        new Request("https://cloud.hypequery.com/api/clickhouse/connection"),
        "https://cloud.hypequery.com",
      ),
    ).toBe(false);
    expect(
      isSameOriginRequest(
        new Request("https://cloud.hypequery.com/api/clickhouse/connection", {
          headers: { origin: "not-a-url" },
        }),
        "https://cloud.hypequery.com",
      ),
    ).toBe(false);
    expect(
      isSameOriginRequest(
        new Request("https://cloud.hypequery.com/api/clickhouse/connection", {
          headers: { origin: "https://attacker.example" },
        }),
        "https://cloud.hypequery.com",
      ),
    ).toBe(false);
  });
});
