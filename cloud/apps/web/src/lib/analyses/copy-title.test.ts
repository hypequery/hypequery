import { describe, expect, it } from "vitest";
import { copySuffixTitle, copyTitle } from "./copy-title";

describe("copyTitle", () => {
  it("prefixes once and never splits a character at the limit", () => {
    expect(copyTitle("Carriers")).toBe("Copy of Carriers");
    expect(copyTitle("Copy of Carriers")).toBe("Copy of Carriers");
    const long = copyTitle(`a${"😀".repeat(119)}`);
    expect(Array.from(long)).toHaveLength(120);
    expect(JSON.stringify(long)).not.toMatch(/\\ud83d"/);
  });
});

describe("copySuffixTitle", () => {
  it("adds the suffix and never splits a character at the limit", () => {
    expect(copySuffixTitle("Revenue")).toBe("Revenue (copy)");
    const long = copySuffixTitle(`a${"😀".repeat(130)}`);
    expect(Array.from(long)).toHaveLength(120);
    expect(long.endsWith("😀 (copy)")).toBe(true);
    expect(JSON.stringify(long)).not.toMatch(/\\ud83d /);
  });
});
