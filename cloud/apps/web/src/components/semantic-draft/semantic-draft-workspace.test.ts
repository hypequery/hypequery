import { describe, expect, it } from "vitest";

import type { ChatEvent } from "@/lib/assistant/chat";
import { readNdjson } from "@/lib/assistant/chat-stream";
import { withUserText } from "@/lib/chat/transcript";

function stream(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("readNdjson", () => {
  it("parses lines split across chunks, including an unterminated last line", async () => {
    const events: ChatEvent[] = [];
    await readNdjson(
      stream([
        '{"type":"text","del',
        'ta":"hi"}\n{"type":"error","message":"x"}\n',
        '{"type":"done","messages":[]}',
      ]),
      (event) => events.push(event),
    );
    expect(events).toEqual([
      { type: "text", delta: "hi" },
      { type: "error", message: "x" },
      { type: "done", messages: [] },
    ]);
  });
});

describe("readNdjson cleanup", () => {
  it("cancels the stream when the handler throws", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"text","delta":"a"}\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      readNdjson(body, () => {
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(cancelled).toBe(true);
  });
});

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
