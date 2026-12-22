import { describe, expect, it } from "vitest";
import { MAX_CONTEXT_NOTE_CHARACTERS, noteLength, sanitizeContextNote } from "./note";

describe("sanitizeContextNote", () => {
  it("trims and keeps plain text with line breaks", () => {
    expect(sanitizeContextNote("  Our fiscal year starts in April.\r\nRevenue is net.  ")).toEqual({
      ok: true,
      note: "Our fiscal year starts in April.\nRevenue is net.",
      redacted: [],
    });
  });

  it("treats empty, blank and absent as no note", () => {
    for (const empty of ["", "  \n\t ", null, undefined, "\u0000\u200b"]) {
      expect(sanitizeContextNote(empty)).toEqual({ ok: true, note: null, redacted: [] });
    }
  });

  it("strips control and invisible characters and turns tabs into spaces", () => {
    const result = sanitizeContextNote(
      "a\u0000b\u0007c\u001bd\u007fe\u0085f\u2028g\u202eh\u200bi\tj",
    );
    expect(result).toEqual({ ok: true, note: "abcde\nf\nghi j", redacted: [] });
  });

  it("caps at 2048 characters, counting an emoji once, and never cuts silently", () => {
    expect(sanitizeContextNote("x".repeat(MAX_CONTEXT_NOTE_CHARACTERS))).toMatchObject({
      ok: true,
    });
    expect(sanitizeContextNote("😀".repeat(MAX_CONTEXT_NOTE_CHARACTERS))).toMatchObject({
      ok: true,
    });
    expect(sanitizeContextNote("x".repeat(MAX_CONTEXT_NOTE_CHARACTERS + 1))).toEqual({
      ok: false,
      reason: "too_long",
    });
  });

  it("measures the cap after stripping, so removed characters don't count", () => {
    expect(sanitizeContextNote("\u0000".repeat(5_000) + "ok")).toEqual({
      ok: true,
      note: "ok",
      redacted: [],
    });
  });

  it("replaces pasted credentials before storing, and says what kind", () => {
    const result = sanitizeContextNote(
      "Use password: hunter2 and key sk-ant-abcdefghijklmnopqrstuvwx for the sync.",
    );
    expect(result).toMatchObject({ ok: true, redacted: expect.arrayContaining(["password"]) });
    if (result.ok) {
      expect(result.note).not.toContain("hunter2");
      expect(result.note).not.toContain("sk-ant-abcdefgh");
      expect(result.note).toContain("[redacted");
    }
  });

  it("refuses anything that isn't text", () => {
    expect(sanitizeContextNote(42)).toEqual({ ok: false, reason: "not_text" });
    expect(sanitizeContextNote({})).toEqual({ ok: false, reason: "not_text" });
  });
});

describe("noteLength", () => {
  it("counts code points of the stored text", () => {
    expect(noteLength("  é😀 ")).toBe(2);
    expect(noteLength("x".repeat(2049))).toBe(2049);
  });
});
