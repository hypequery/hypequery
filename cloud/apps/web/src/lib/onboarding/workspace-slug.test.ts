import { describe, expect, it } from "vitest";
import { suggestWorkspaceSlug, workspaceSlugProblem } from "./workspace-slug";

describe("workspace slug", () => {
  it("suggests the organisation's slug alone, falling back to the project's", () => {
    expect(suggestWorkspaceSlug("Acme Co.", "Analytics")).toBe("acme-co");
    expect(suggestWorkspaceSlug("  Ünïcode & Sons ", "x")).toBe("n-code-sons");
    expect(suggestWorkspaceSlug("!!!", "Production")).toBe("production");
    expect(suggestWorkspaceSlug("a".repeat(80))).toHaveLength(63);
  });

  it("accepts a DNS-safe slug", () => {
    expect(workspaceSlugProblem("acme")).toBeNull();
    expect(workspaceSlugProblem("acme-data-2")).toBeNull();
    expect(workspaceSlugProblem("a".repeat(63))).toBeNull();
  });

  it("explains each rule briefly", () => {
    expect(workspaceSlugProblem("")).toBe("Enter a URL.");
    expect(workspaceSlugProblem("ab")).toBe("Use at least 3 characters.");
    expect(workspaceSlugProblem("a".repeat(64))).toBe("Use 63 characters or fewer.");
    for (const bad of ["Acme", "acme_co", "-acme", "acme-", "ac--me", "acme.co"]) {
      expect(workspaceSlugProblem(bad)).toBe("Use lowercase letters, numbers and single hyphens.");
    }
    expect(workspaceSlugProblem("www")).toBe("That URL is reserved.");
    expect(workspaceSlugProblem("api")).toBe("That URL is reserved.");
  });
});
