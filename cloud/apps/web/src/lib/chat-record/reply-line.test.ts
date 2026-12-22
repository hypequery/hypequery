import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

const { replyLine } = await import("./feedback");

describe("the team's reply, as its sender reads it", () => {
  it("says where a sent answer stands", () => {
    expect(replyLine("open")).toBe("Sent to your team");
    expect(replyLine("inDraft")).toBe("Your team is fixing this");
    expect(replyLine("released")).toBe("Fixed and published");
    expect(replyLine("noChange")).toBe("Reviewed by your team: the answer is right");
    expect(replyLine("dismissed")).toBe("Reviewed by your team: won't change");
  });
});
