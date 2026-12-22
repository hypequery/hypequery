import { describe, expect, it } from "vitest";
import {
  EMBED_CHAT_UNAVAILABLE,
  retryAfterSeconds,
  tokenLimitReached,
  tokenOverage,
  utcMonthStartDay,
} from "./limits";

const caps = { tenantTokensPerMonth: 1_000 };

describe("embedded chat token caps", () => {
  it("refuses at the provider's per-tenant cap only", () => {
    expect(tokenLimitReached({ tenantTokens: 999, organizationTokens: 4_999 }, caps)).toBeNull();
    expect(tokenLimitReached({ tenantTokens: 1_000, organizationTokens: 1_000 }, caps)).toBe(
      "tenant-tokens",
    );
    // The organisation has no token cap: its plan's AI credit limits it.
    expect(
      tokenLimitReached({ tenantTokens: 0, organizationTokens: 500_000_000 }, caps),
    ).toBeNull();
  });

  it("measures overage against the tenant's cap", () => {
    expect(tokenOverage({ tenantTokens: 900, organizationTokens: 1_000 }, caps)).toBe(-100);
    expect(tokenOverage({ tenantTokens: 1_200, organizationTokens: 500_000_000 }, caps)).toBe(200);
    expect(tokenOverage({ tenantTokens: 1_000, organizationTokens: 1_000 }, caps)).toBe(0);
  });

  it("tells end users only that the assistant is unavailable, never about billing", () => {
    expect(EMBED_CHAT_UNAVAILABLE).toEqual({
      status: 503,
      code: "HQ_CLOUD_EMBED_CHAT_UNAVAILABLE",
      message: "The assistant isn't available right now.",
    });
    expect(EMBED_CHAT_UNAVAILABLE.message).not.toMatch(/credit|plan|upgrade|billing/i);
  });

  it("says when daily and monthly limits start again (UTC)", () => {
    const now = new Date("2026-11-30T23:59:00Z");
    expect(retryAfterSeconds("user-messages", now)).toBe(60);
    expect(retryAfterSeconds("tenant-messages", now)).toBe(60);
    expect(retryAfterSeconds("tenant-tokens", now)).toBe(60);
    expect(utcMonthStartDay(now)).toBe("2026-11-01");
  });
});
