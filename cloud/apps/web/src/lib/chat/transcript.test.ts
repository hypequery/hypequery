import { describe, expect, it } from "vitest";

import { textOf, withUserText } from "./transcript";

describe("withUserText", () => {
  it("starts a new user turn after the assistant", () => {
    expect(
      withUserText(
        [
          { role: "user", content: "a" },
          { role: "assistant", content: "b" },
        ],
        "c",
      ),
    ).toEqual([
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);
  });

  it("joins the tool results a paused turn ended with, so roles alternate", () => {
    const results = {
      role: "user" as const,
      content: [{ type: "tool_result" as const, tool_use_id: "t", content: "{}" }],
    };
    expect(withUserText([results], "go on")).toEqual([
      { role: "user", content: [...results.content, { type: "text", text: "go on" }] },
    ]);
  });
});

describe("textOf", () => {
  it("shows text blocks only", () => {
    expect(
      textOf({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm", signature: "s" },
          { type: "text", text: "One", citations: null },
          { type: "tool_use", id: "t", name: "get_draft", input: {} },
          { type: "text", text: "Two", citations: null },
        ],
      }),
    ).toBe("One\nTwo");
  });
});
