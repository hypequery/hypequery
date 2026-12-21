import { describe, expect, it } from "vitest";
import { isTurnEnd, usageLimitEvent } from "./protocol";

const refusal = (error: Record<string, unknown>) => ({
  error: { code: "HQ_CLOUD_EMBED_USAGE_LIMIT", message: "Limit reached.", ...error },
});

describe("usageLimitEvent", () => {
  it("maps a usage-limit refusal to the host event with its limit and retry time", () => {
    expect(usageLimitEvent(429, refusal({ limit: "tenant-tokens" }), "86400")).toEqual({
      type: "usageLimit",
      message: "Limit reached.",
      limit: "tenant-tokens",
      retryAfterSeconds: 86_400,
    });
  });

  it("keeps the message when the limit is unknown or the retry time is unusable", () => {
    expect(usageLimitEvent(429, refusal({ limit: "galaxy-tokens" }), "soon")).toEqual({
      type: "usageLimit",
      message: "Limit reached.",
    });
    expect(usageLimitEvent(429, refusal({}), null)).toEqual({
      type: "usageLimit",
      message: "Limit reached.",
    });
  });

  it("is null for anything that is not a usage-limit refusal", () => {
    expect(usageLimitEvent(200, refusal({ limit: "user-messages" }))).toBeNull();
    expect(
      usageLimitEvent(429, { error: { code: "HQ_CLOUD_TENANT_RATE_LIMITED", message: "x" } }),
    ).toBeNull();
    expect(usageLimitEvent(429, "Too many requests")).toBeNull();
    expect(usageLimitEvent(429, { error: { code: "HQ_CLOUD_EMBED_USAGE_LIMIT" } })).toBeNull();
  });
});

describe("isTurnEnd", () => {
  it("knows a turn's last line by its reason, and nothing else", () => {
    for (const reason of ["done", "error", "stopped", "timeout"])
      expect(isTurnEnd({ type: "end", reason } as never)).toBe(true);
    expect(isTurnEnd({ type: "end", reason: "later" } as never)).toBe(false);
    expect(isTurnEnd({ type: "done" })).toBe(false);
  });
});
