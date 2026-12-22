import { describe, expect, it } from "vitest";
import { embedApiOrigin } from "./hosted-embed";

describe("hosted embed API origin", () => {
  it("is the customer domain, unless overridden for local development", () => {
    expect(embedApiOrigin("acme-analytics", undefined)).toBe(
      "https://acme-analytics.hypequery.app",
    );
    expect(embedApiOrigin("acme", "http://{slug}.localhost:3001/ignored")).toBe(
      "http://acme.localhost:3001",
    );
  });
});
