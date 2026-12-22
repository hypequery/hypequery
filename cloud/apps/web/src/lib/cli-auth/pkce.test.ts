import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  hashCliAuthorizationCode,
  isCliAuthorizationCode,
  isCliAuthorizationRequestId,
  issueCliAuthorizationCode,
  issueCliAuthorizationRequestId,
  parseLoopbackRedirectUri,
} from "./pkce";

describe("CLI PKCE authorization", () => {
  // Stored digests depend on these exact bytes: a change here orphans every live code.
  it("keeps its code format and stored digest (known answer)", () => {
    const issued = issueCliAuthorizationCode(new Uint8Array(32).fill(7));
    expect(issued.code).toBe("hqac_v1_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    expect(issued.hashedCode).toBe(
      "c71a66855fa2d982b21b3a8e298ec2b5394ba04596f4abba1bd38c0aea2b4fd2",
    );
    expect(hashCliAuthorizationCode(issued.code)).toBe(
      createHash("sha256")
        .update("hypequery:cli-authorization-code:v1\0")
        .update(issued.code)
        .digest("hex"),
    );
  });

  it("issues a fixed-format authorization code and domain-separated digest", () => {
    const issued = issueCliAuthorizationCode(new Uint8Array(32).fill(7));
    expect(issued.code).toMatch(/^hqac_v1_[A-Za-z0-9_-]{43}$/);
    expect(isCliAuthorizationCode(issued.code)).toBe(true);
    expect(issued.hashedCode).toBe(hashCliAuthorizationCode(issued.code));
    expect(issued.hashedCode).not.toBe(createHash("sha256").update(issued.code).digest("hex"));
  });

  it("issues request handles that survive Better Auth callbackURL validation", () => {
    const id = issueCliAuthorizationRequestId(new Uint8Array(32).fill(9));
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isCliAuthorizationRequestId(id)).toBe(true);
    // The relative-path rule Better Auth applies to a callbackURL query.
    expect(`/cli/authorize?request=${id}`).toMatch(
      /^\/(?!\/|\\|%2f|%5c)[\w\-.+/@]*(?:\?[\w\-.+/=&%@]*)?$/,
    );
    expect(isCliAuthorizationRequestId("short")).toBe(false);
    expect(isCliAuthorizationRequestId(`${"a".repeat(42)}:`)).toBe(false);
  });

  it("accepts only an exact dynamic loopback callback", () => {
    expect(parseLoopbackRedirectUri("http://127.0.0.1:49152/callback")).toBe(
      "http://127.0.0.1:49152/callback",
    );
    expect(parseLoopbackRedirectUri("http://localhost:49152/callback")).toBeNull();
    expect(parseLoopbackRedirectUri("http://127.0.0.1:49152/other")).toBeNull();
    expect(
      parseLoopbackRedirectUri("http://127.0.0.1:49152/callback?redirect=https://evil.example"),
    ).toBeNull();
    expect(parseLoopbackRedirectUri("https://127.0.0.1:49152/callback")).toBeNull();
  });
});
