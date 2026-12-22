import { describe, expect, it } from "vitest";
import { isGitBranchName } from "./branch-target";

describe("Git branch source context", () => {
  it("accepts common Git branch names", () => {
    expect(isGitBranchName("main")).toBe(true);
    expect(isGitBranchName("feature/customer-retention")).toBe(true);
    expect(isGitBranchName("release/2026.07")).toBe(true);
  });

  it("rejects unsafe or ambiguous ref names", () => {
    for (const branch of [
      "",
      "-main",
      ".hidden",
      "feature//billing",
      "feature/../main",
      "release.lock",
      "feature@{upstream}",
      "feature name",
    ]) {
      expect(isGitBranchName(branch)).toBe(false);
    }
  });
});
