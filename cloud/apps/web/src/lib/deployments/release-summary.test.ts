import { describe, expect, it } from "vitest";
import { liveSummary, releaseLabel } from "./release-summary";

const release = (
  identity: string,
  version: { number: number; draftName: string | null } | null,
) => ({
  releaseIdentity: identity,
  version: version && { ...version, label: `v${version.number}` },
});

describe("release summary", () => {
  it("names releases by short identity, never by version number", () => {
    expect(releaseLabel(release("a".repeat(64), { number: 3, draftName: "x" }))).toBe("aaaaaaaa");
    expect(releaseLabel(release("b1e3b3f7".padEnd(64, "0"), null))).toBe("b1e3b3f7");
  });

  it("states what is live and since when", () => {
    const releases = [release("a".repeat(64), { number: 2, draftName: "add-channel" })] as never;
    expect(
      liveSummary({
        current: {
          releaseIdentity: "a".repeat(64),
          activatedAt: "2026-10-19T11:51:00.000Z",
        } as never,
        releases,
      }),
    ).toBe("Live: aaaaaaaa · add-channel · since 19 Oct 2026, 11:51 UTC");
    expect(liveSummary({ current: null, releases })).toMatch(/^Nothing is live yet/);
  });
});
