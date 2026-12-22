import { describe, expect, it } from "vitest";
import { renderThread } from "./render";

const query = {
  dataset: "shipments",
  title: "Shipments by carrier",
  query: { measures: ["shipments"], dimensions: ["carrier"] },
};

describe("thread rendering", () => {
  it("still shows a stored card whose chart asked for compare, from an older release", () => {
    const items = renderThread([
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "old",
            name: "run_query",
            input: { ...query, chart: { type: "bar", compare: "previous-year" } },
          },
        ],
      } as never,
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "old", content: '{"rows":[]}' }],
      },
    ]);
    expect(items).toContainEqual(expect.objectContaining({ kind: "answer", answerId: "old" }));
  });

  it("shows a failed query's step with why it failed, as it ran, never its text", () => {
    const failure = {
      category: "input-invalid",
      code: "HQ_FIELD_UNKNOWN",
      requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    };
    const items = renderThread([
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "failed", name: "run_query", input: query },
          { type: "tool_use", id: "bad", name: "run_query", input: { dataset: "shipments" } },
        ],
      } as never,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "failed",
            content: '{"error":"Unknown field <b>"}',
            is_error: true,
            hypequery_query_failure: failure,
          } as never,
          // Refused before it ran: nothing to say beyond the model's reply.
          { type: "tool_result", tool_use_id: "bad", content: "invalid", is_error: true },
        ],
      },
    ]);
    expect(items).toEqual([
      {
        kind: "step",
        label: "A query did not run; the reason went back to the assistant",
        ok: false,
        failure,
      },
    ]);
  });

  it("shows text and an answer card per successful query, never thinking or rows", () => {
    const items = renderThread([
      { role: "user", content: [{ type: "text", text: "Which carriers ship most?" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "s" },
          { type: "text", text: "Let me check." },
          { type: "tool_use", id: "ok", name: "run_query", input: query },
          { type: "tool_use", id: "bad", name: "run_query", input: { ...query, title: "Broken" } },
        ],
      } as never,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "ok",
            content: '{"rows":[{"carrier":"DHL","shipments":12}]}',
          },
          { type: "tool_result", tool_use_id: "bad", content: "Unknown measure", is_error: true },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "DHL leads." }] },
    ]);
    expect(items).toEqual([
      { kind: "user", text: "Which carriers ship most?" },
      { kind: "assistant", text: "Let me check." },
      {
        kind: "answer",
        answerId: "ok",
        title: "Shipments by carrier",
        dataset: "shipments",
        query: query.query,
        chart: { type: "bar", x: "carrier", y: ["shipments"] },
      },
      { kind: "assistant", text: "DHL leads." },
    ]);
    expect(JSON.stringify(items)).not.toContain("12");
  });

  it("keeps a reloaded answer's stored request ID", () => {
    const items = renderThread([
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "ok", name: "run_query", input: query }],
      } as never,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "ok",
            content: "{}",
            hypequery_request_id: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
          } as never,
        ],
      },
    ]);
    expect(items).toEqual([
      expect.objectContaining({
        kind: "answer",
        answerId: "ok",
        requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
      }),
    ]);
  });

  it("keeps a result's content and its request ID independently", () => {
    const id = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
    const items = renderThread([
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "saved",
            name: "create_analysis",
            input: { title: "Carrier costs" },
          },
          { type: "tool_use", id: "bad", name: "create_analysis", input: {} },
        ],
      } as never,
      {
        role: "user",
        content: [
          // A request ID beside string content: the content is still read.
          {
            type: "tool_result",
            tool_use_id: "saved",
            content: JSON.stringify({ analysisId: id, title: "Carrier costs" }),
            hypequery_request_id: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
          } as never,
          // A failed result's content is never read, with or without an ID.
          {
            type: "tool_result",
            tool_use_id: "bad",
            is_error: true,
            content: JSON.stringify({ analysisId: id, title: "Never saved" }),
          },
        ],
      },
    ]);
    expect(items).toEqual([
      { kind: "dashboard", action: "created", dashboardId: id, title: "Carrier costs" },
    ]);
  });

  it("shows the dashboards the assistant created or changed", () => {
    const id = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
    const items = renderThread([
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "c", name: "create_analysis", input: {} },
          { type: "tool_use", id: "u", name: "update_analysis", input: {} },
        ],
      } as never,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "c",
            content: JSON.stringify({ analysisId: id, title: "Overview", revision: 1 }),
          },
          { type: "tool_result", tool_use_id: "u", content: "changed", is_error: true },
        ],
      },
    ]);
    expect(items).toEqual([
      { kind: "dashboard", action: "created", dashboardId: id, title: "Overview" },
    ]);
  });

  it("shows the user's own words, not the app's context note stored with them", () => {
    const items = renderThread([
      {
        role: "user",
        content: [
          { type: "text", text: "add churn" },
          { type: "text", text: "<context>The user has the dashboard open.</context>" },
        ],
      },
    ]);
    expect(items).toEqual([{ kind: "user", text: "add churn" }]);
  });
  it("leaves inspect probes out, as the live chat does", () => {
    const items = renderThread([
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "probe",
            name: "run_query",
            input: { ...query, title: "Inspect carriers", display: "inspect" },
          },
          { type: "tool_use", id: "final", name: "run_query", input: query },
        ],
      } as never,
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "probe", content: '{"rows":[]}' },
          { type: "tool_result", tool_use_id: "final", content: '{"rows":[]}' },
        ],
      },
    ]);
    expect(items.filter((item) => item.kind === "answer")).toEqual([
      expect.objectContaining({ kind: "answer", answerId: "final", title: query.title }),
    ]);
  });
});
