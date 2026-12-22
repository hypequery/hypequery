import { describe, expect, it } from "vitest";
import { usageSubjectHash } from "./subject";

describe("usage subject pseudonym", () => {
  it("is stable, and distinct across tenants and projects", () => {
    const subject = usageSubjectHash("project-a", "acme", "user-1");
    expect(subject).toBe(usageSubjectHash("project-a", "acme", "user-1"));
    expect(subject).toMatch(/^[0-9a-f]{64}$/);
    expect(subject).not.toContain("user-1");
    expect(usageSubjectHash("project-a", "globex", "user-1")).not.toBe(subject);
    expect(usageSubjectHash("project-b", "acme", "user-1")).not.toBe(subject);
  });
});
