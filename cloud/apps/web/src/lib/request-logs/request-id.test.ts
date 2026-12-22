import { describe, expect, it } from "vitest";

import { parseRequestId, requestLogHref } from "./request-id";

describe("request IDs", () => {
  it("accepts a pasted request ID, trimmed and lowercased", () => {
    expect(parseRequestId("  3F1D9C2E-5B4A-4C8D-9E7F-1A2B3C4D5E6F \n")).toBe(
      "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    );
    expect(requestLogHref("3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f")).toBe(
      "/logs?request=3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    );
  });

  it("refuses anything that isn't one, so search stays search", () => {
    for (const value of [
      undefined,
      null,
      "",
      "orders",
      "3f1d9c2e",
      "req_0123456789abcdef",
      "../x",
    ]) {
      expect(parseRequestId(value)).toBeNull();
    }
  });
});
