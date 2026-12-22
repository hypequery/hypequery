import { describe, expect, it } from "vitest";

import { ndjsonLines } from "./transport";

function stream(chunks: string[], onCancel?: () => void) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (!onCancel) controller.close();
    },
    cancel: onCancel,
  });
}

async function collect<T>(iterable: AsyncIterable<T>) {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

describe("ndjsonLines", () => {
  it("parses lines split across chunks, including an unterminated last line", async () => {
    expect(
      await collect(
        ndjsonLines(
          stream([
            '{"type":"text","del',
            'ta":"hi"}\n{"type":"error","message":"x"}\n',
            '{"type":"done","messages":[]}',
          ]),
        ),
      ),
    ).toEqual([
      { type: "text", delta: "hi" },
      { type: "error", message: "x" },
      { type: "done", messages: [] },
    ]);
  });

  it("cancels the body when the consumer stops early", async () => {
    let cancelled = false;
    const body = stream(['{"type":"text","delta":"a"}\n'], () => {
      cancelled = true;
    });
    const events = ndjsonLines(body);
    await events.next();
    await events.return(undefined);
    expect(cancelled).toBe(true);
  });
});
