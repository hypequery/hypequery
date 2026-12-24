import { describe, expect, it } from "vitest";

import { isCredentialActive } from "./credential-status";

describe("credential status", () => {
  const now = Date.parse("2026-08-01T12:00:00.000Z");

  it("keeps an unrevoked, unexpired credential active", () => {
    expect(
      isCredentialActive(
        {
          expiresAt: "2026-08-02T12:00:00.000Z",
          revokedAt: null,
        },
        now,
      ),
    ).toBe(true);
  });

  it("marks revoked or expired credentials inactive", () => {
    expect(
      isCredentialActive(
        {
          expiresAt: "2026-08-02T12:00:00.000Z",
          revokedAt: "2026-08-01T11:00:00.000Z",
        },
        now,
      ),
    ).toBe(false);
    expect(
      isCredentialActive(
        {
          expiresAt: "2026-08-01T12:00:00.000Z",
          revokedAt: null,
        },
        now,
      ),
    ).toBe(false);
  });
});
