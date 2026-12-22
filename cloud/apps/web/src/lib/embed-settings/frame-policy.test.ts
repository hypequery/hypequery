import { describe, expect, it } from "vitest";
import { embedFrameEndpointSlug, embedFrameAncestors } from "./frame-policy";

describe("hosted embed frame policy", () => {
  it("finds the endpoint a hosted embed URL belongs to", () => {
    expect(embedFrameEndpointSlug("/embed/orders-123/chat")).toBe("orders-123");
    expect(embedFrameEndpointSlug("/embed/orders-123")).toBe("orders-123");
    for (const path of ["/embed", "/embed/", "/embed/Bad_Slug/x", "/embedded/x", "/login"]) {
      expect(embedFrameEndpointSlug(path), path).toBeNull();
    }
  });

  it("lets only the listed origins frame it, and nothing otherwise", () => {
    expect(embedFrameAncestors(["https://app.acme.com", "https://*.acme.io"])).toEqual([
      "https://app.acme.com",
      "https://*.acme.io",
    ]);
    expect(embedFrameAncestors([])).toEqual(["'none'"]);
    expect(embedFrameAncestors(null)).toEqual(["'none'"]);
  });

  it("drops a stored origin CSP can't express instead of failing the page", () => {
    expect(embedFrameAncestors(["http://[::1]:3000", "https://app.acme.com"])).toEqual([
      "https://app.acme.com",
    ]);
    expect(embedFrameAncestors(["https://a.com; sandbox"])).toEqual(["'none'"]);
  });
});
