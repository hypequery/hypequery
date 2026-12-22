import { describe, expect, it } from "vitest";
import { escapeHtml } from "./html-escape";

describe("escapeHtml", () => {
  it("escapes markup and both quotes, and nothing else", () => {
    expect(escapeHtml(`<a href="x" title='y'>Tom & Jerry</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;Tom &amp; Jerry&lt;/a&gt;",
    );
    expect(escapeHtml("plain text, café")).toBe("plain text, café");
  });

  it("escapes an ampersand once, so entities in the input stay literal", () => {
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });
});
