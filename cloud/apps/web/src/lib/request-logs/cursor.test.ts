import { describe, expect, it } from "vitest";
import { decodeRequestLogCursor, encodeRequestLogCursor } from "./cursor";

describe("request log cursor", () => {
  it("round-trips the stable timestamp and request ID boundary", () => {
    const cursor = {
      startedAt: new Date("2026-09-21T10:00:00.000Z"),
      requestId: "request-42",
    };
    expect(decodeRequestLogCursor(encodeRequestLogCursor(cursor))).toEqual(cursor);
  });

  it.each([undefined, "", "not-base64", Buffer.from("[]").toString("base64url")])(
    "rejects an invalid cursor without throwing",
    (value) => expect(decodeRequestLogCursor(value)).toBeNull(),
  );
});
