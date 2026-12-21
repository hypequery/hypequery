import { describe, expect, it } from "vitest";
import {
  childCloudTraceContext,
  createCloudTraceContext,
  formatCloudTraceparent,
  parseCloudTraceparent,
} from "./trace.js";

describe("the app's trace context", () => {
  it("creates and parses a W3C traceparent", () => {
    const context = createCloudTraceContext((size) => new Uint8Array(size).fill(0xab));
    expect(context).toEqual({
      traceId: "ab".repeat(16),
      spanId: "ab".repeat(8),
      traceFlags: "01",
      traceparent: `00-${"ab".repeat(16)}-${"ab".repeat(8)}-01`,
    });
    expect(parseCloudTraceparent(context.traceparent)).toEqual(context);
  });

  it.each([undefined, null, "", "00-bad", `00-${"0".repeat(32)}-${"a".repeat(16)}-01`])(
    "rejects malformed or all-zero correlation",
    (value) => expect(parseCloudTraceparent(value)).toBeNull(),
  );

  it("continues a parent's trace with a new span and its sampling decision", () => {
    const parent = parseCloudTraceparent(`00-${"1".repeat(32)}-${"2".repeat(16)}-00`)!;
    const child = childCloudTraceContext(parent, (size) => new Uint8Array(size).fill(0x0c));
    expect(child).toEqual({
      traceId: "1".repeat(32),
      spanId: "0c".repeat(8),
      traceFlags: "00",
      traceparent: `00-${"1".repeat(32)}-${"0c".repeat(8)}-00`,
    });
  });

  it("formats span context ids and refuses invalid ones", () => {
    expect(formatCloudTraceparent("a".repeat(32), "b".repeat(16), 1)?.traceparent).toBe(
      `00-${"a".repeat(32)}-${"b".repeat(16)}-01`,
    );
    expect(formatCloudTraceparent("0".repeat(32), "b".repeat(16), 1)).toBeNull();
  });
});
