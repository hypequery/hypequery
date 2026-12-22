import { describe, expect, it } from "vitest";

import { defaultProtocolProjectName } from "./default-target";
import { projectProtocolTarget } from "./protocol-target";

describe("defaultProtocolProjectName", () => {
  it("uses the organisation slug for a readable default target", () => {
    expect(defaultProtocolProjectName({ id: "org_1", slug: "acme" })).toBe("acme:analytics");
  });

  it("uses a user-defined project slug", () => {
    expect(defaultProtocolProjectName({ id: "org_1", slug: "acme" }, "customer-data")).toBe(
      "acme:customer-data",
    );
  });

  it("creates a deterministic valid fallback for unusual slugs", () => {
    const organization = {
      id: "org_unusual",
      slug: `${"not target safe ".repeat(20)}💥`,
    };
    const project = defaultProtocolProjectName(organization);

    expect(defaultProtocolProjectName(organization)).toBe(project);
    expect(project).toContain(":analytics");
    expect(Buffer.byteLength(project)).toBeLessThanOrEqual(128);
    expect(() => projectProtocolTarget(project)).not.toThrow();
  });
});
