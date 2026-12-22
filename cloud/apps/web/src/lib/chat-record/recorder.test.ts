import { describe, expect, it, vi } from "vitest";

import { createTurnRecorder, type EventRow, type TurnRecordSink } from "./recorder";
import { MAX_RECORD_BYTES } from "./model";

function fakeSink() {
  const records: unknown[] = [];
  const events = new Map<number, EventRow>();
  const finished: unknown[] = [];
  const sink: TurnRecordSink & { failNext?: boolean } = {
    async insertRecord(row) {
      records.push(row);
    },
    async insertEvents(_id, rows) {
      if (sink.failNext) {
        sink.failNext = false;
        throw new Error("connection reset");
      }
      // Idempotent by seq, as the table's key is.
      for (const row of rows) if (!events.has(row.seq)) events.set(row.seq, row);
    },
    async finishRecord(_id, totals) {
      finished.push(totals);
    },
  };
  return { sink, records, events, finished };
}

const start = {
  projectId: "project-1",
  surface: "published" as const,
  actor: { kind: "member" as const, userId: "user-1" },
  assistantRequestId: "req-1",
};

const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 };

const ordered = (events: Map<number, EventRow>) =>
  [...events.values()].sort((a, b) => a.seq - b.seq);

describe("the turn recorder", () => {
  it("writes nothing until the turn is placed in its thread", async () => {
    const { sink, records } = fakeSink();
    const recorder = createTurnRecorder(start, { sink });
    recorder.modelRequest({
      model: "claude-opus-5-5",
      usage,
      stopReason: "end_turn",
      latencyMs: 9,
    });
    await recorder.flush();
    expect(records).toEqual([]);
    recorder.begin({ threadId: "thread-1", turnIndex: 2 }, { question: "Revenue by region" });
    await recorder.flush();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ threadId: "thread-1", turnIndex: 2, id: recorder.id });
  });

  it("records a refused first query as its own attempt, then the retry and its result", async () => {
    const { sink, events, finished } = fakeSink();
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    recorder.observeQuery({
      toolUseId: "toolu_1",
      display: "answer",
      dataset: "orders",
      title: "Revenue",
      query: { measures: ["revenue"] },
      outcome: {
        ok: false,
        status: 400,
        message: "Unknown measure revenue.",
        category: "input-invalid",
        code: "HQ_UNKNOWN_FIELD",
        requestId: "gw-1",
      },
      durationMs: 12,
    });
    recorder.toolCall({
      toolUseId: "toolu_1",
      name: "run_query",
      input: { dataset: "orders" },
      isError: true,
      latencyMs: 13,
    });
    recorder.observeQuery({
      toolUseId: "toolu_2",
      display: "answer",
      dataset: "orders",
      title: "Revenue",
      query: { measures: ["gross_revenue"], dimensions: ["region"] },
      outcome: { ok: true, rows: [{ region: "EU", gross_revenue: 1_236_500 }], requestId: "gw-2" },
      answer: {
        answerId: "toolu_2",
        title: "Revenue",
        dataset: "orders",
        query: { measures: ["gross_revenue"], dimensions: ["region"] },
        chart: { type: "bar" } as never,
        requestId: "gw-2",
      },
      durationMs: 20,
    });
    recorder.toolCall({
      toolUseId: "toolu_2",
      name: "run_query",
      input: { dataset: "orders" },
      isError: false,
      latencyMs: 21,
    });
    await recorder.end({ replyText: "EU leads with £1.24M; 7 other things." });

    const kinds = ordered(events).map((event) => event.kind);
    expect(kinds).toEqual([
      "query.attempt",
      "tool.call",
      "query.attempt",
      "interpretation",
      "query.result",
      "answer",
      "tool.call",
      "claims",
      "turn.end",
    ]);
    const [refused, , retry] = ordered(events);
    expect(refused!.body).toMatchObject({
      outcome: "refused",
      code: "HQ_UNKNOWN_FIELD",
      attempt: 1,
      requestId: "gw-1",
    });
    expect(retry!.body).toMatchObject({ outcome: "ok", attempt: 2, retryOf: "toolu_1" });
    const result = ordered(events)[4]!;
    expect(ordered(events)[3]!.body).toMatchObject({ status: "absent" });
    // Metadata only: rows stay in the transcript.
    expect(result.body).toMatchObject({ rowCount: 1, columns: ["region", "gross_revenue"] });
    expect(result.body).not.toHaveProperty("rows");
    expect(result.answerId).toBe("toolu_2");
    const claims = ordered(events).find((event) => event.kind === "claims")!;
    expect(claims.body).toMatchObject({
      unmatched: 1,
      claims: [
        { text: "£1.24M", match: { column: "gross_revenue", rowKey: { region: "EU" } } },
        { text: "7" },
      ],
    });
    expect(finished[0]).toMatchObject({ outcome: "answered", errorCode: null });
  });

  it("redacts credentials in recorded tool inputs", async () => {
    const { sink, events } = fakeSink();
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    recorder.toolCall({
      toolUseId: "toolu_1",
      name: "propose_draft",
      input: { request: "Use clickhouse://default:hunter22@db.example.com:8443 for staging" },
      isError: false,
      latencyMs: 1,
    });
    await recorder.flush();
    const text = JSON.stringify([...events.values()]);
    expect(text).not.toContain("hunter22");
    expect(text).toContain("[redacted password]");
    // A draft proposal is also its own event.
    expect([...events.values()].map((event) => event.kind)).toEqual(["tool.call", "proposal"]);
  });

  it("totals model requests and their credit", async () => {
    const { sink, events, finished } = fakeSink();
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    recorder.modelRequest({
      model: "claude-opus-5-5",
      usage,
      stopReason: "tool_use",
      latencyMs: 300,
      messageId: "msg_1",
    });
    recorder.modelRequest({
      model: "claude-opus-5-5",
      usage,
      stopReason: "end_turn",
      latencyMs: 200,
    });
    await recorder.end();
    const requests = ordered(events).filter((event) => event.kind === "model.request");
    expect(requests.map((event) => event.body.index)).toEqual([1, 2]);
    expect(requests[0]!.body).toMatchObject({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 5,
      stopReason: "tool_use",
      messageId: "msg_1",
    });
    expect(requests[0]!.body.creditMicros).toBeGreaterThan(0);
    expect(finished[0]).toMatchObject({ inputTokens: 200, outputTokens: 40, outcome: "replied" });
  });

  it("retries a failed flush without writing an event twice", async () => {
    const { sink, events } = fakeSink();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    recorder.event("resolver", { phrases: [] });
    sink.failNext = true;
    await recorder.flush();
    expect(events.size).toBe(0);
    expect(error).toHaveBeenCalledWith(
      "Chat turn record write failed.",
      expect.objectContaining({ event: "chat_turn_record_dropped", step: "flush" }),
    );
    recorder.event("interpretation", {});
    await recorder.flush();
    await recorder.flush();
    expect(ordered(events).map((event) => [event.seq, event.kind])).toEqual([
      [1, "resolver"],
      [2, "interpretation"],
    ]);
    error.mockRestore();
  });

  it("keeps a record within its cap: past it, events keep only their kind", async () => {
    const { sink, events, finished } = fakeSink();
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    const big = "x".repeat(3_900);
    for (let index = 0; index < 400; index++)
      recorder.event("resolver", { phrases: Array.from({ length: 10 }, () => big) });
    await recorder.end();
    const total = [...events.values()].reduce(
      (sum, event) => sum + JSON.stringify(event.body).length,
      0,
    );
    expect(total).toBeLessThan(MAX_RECORD_BYTES + 64 * 1024);
    expect([...events.values()].some((event) => event.body.dropped === true)).toBe(true);
    expect(finished[0]).toMatchObject({ context: { capped: true } });
  });

  it("says how the turn was stored: Stop wins over the loop's success", async () => {
    const { sink, finished } = fakeSink();
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    recorder.loopEnd("success");
    await recorder.end({ reason: "stopped" });
    expect(finished[0]).toMatchObject({ outcome: "stopped" });
    const timedOut = createTurnRecorder(start, { sink });
    timedOut.begin({ threadId: "thread-1", turnIndex: 1 });
    timedOut.loopEnd("timeout", "turn-timeout");
    await timedOut.end({ reason: "failed" });
    expect(finished[1]).toMatchObject({ outcome: "timeout", errorCode: "turn-timeout" });
  });

  it("never throws into the turn when the sink fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sink: TurnRecordSink = {
      insertRecord: async () => {
        throw new Error("down");
      },
      insertEvents: async () => undefined,
      finishRecord: async () => undefined,
    };
    const recorder = createTurnRecorder(start, { sink });
    recorder.begin({ threadId: "thread-1", turnIndex: 0 });
    recorder.event("resolver", {});
    await expect(recorder.end()).resolves.toBeUndefined();
    error.mockRestore();
  });
});
