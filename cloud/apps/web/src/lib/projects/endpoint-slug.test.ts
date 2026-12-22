import { describe, expect, it } from "vitest";
import { createEndpointSlug, isEndpointSlug } from "./endpoint-slug";

const id = "12345678-1234-4567-89ab-123456789abc";

describe("project endpoint slug", () => {
  it("allocates a readable organization and project hostname", () => {
    expect(createEndpointSlug("Acme", "Analytics_EU", false, id)).toBe("acme-analytics-eu");
  });

  it("does not include the internal ID unless resolving a collision", () => {
    expect(createEndpointSlug("acme", "orders", false, id)).toBe("acme-orders");
    expect(createEndpointSlug("acme", "orders", true, id)).toBe("acme-orders-12345678");
  });

  it("distinguishes organizations with the same project name", () => {
    expect(createEndpointSlug("acme", "orders")).not.toBe(createEndpointSlug("other", "orders"));
  });

  it.each([false, true])("keeps long names inside the DNS limit (collision: %s)", (collision) => {
    const slug = createEndpointSlug("acme".repeat(20), "orders", collision, id);
    expect(slug.length).toBeLessThanOrEqual(63);
    expect(isEndpointSlug(slug)).toBe(true);
  });

  it("normalizes punctuation and trims hyphens after truncation", () => {
    expect(createEndpointSlug("---", "💥", false, id)).toBe("project");
    expect(createEndpointSlug("a".repeat(62), "orders", false, id)).toBe("a".repeat(62));
  });

  it("requires a UUID", () => {
    expect(() =>
      createEndpointSlug(
        "acme",
        "orders",
        false,
        "not-a-uuid" as `${string}-${string}-${string}-${string}-${string}`,
      ),
    ).toThrow();
  });
});
