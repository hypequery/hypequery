import { describe, expect, it } from "vitest";
import { modelHistory, storedFailure, storedRequestId, withRequestIds } from "./request-ids";

const id = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

describe("request IDs on stored embed turns", () => {
  it("marks only the answered tool results, and leaves text turns alone", () => {
    const content = withRequestIds(
      [
        { type: "tool_result", tool_use_id: "a", content: "{}" },
        { type: "tool_result", tool_use_id: "b", content: "Unknown measure", is_error: true },
      ],
      new Map([["a", id]]),
    );
    expect(content).toEqual([
      { type: "tool_result", tool_use_id: "a", content: "{}", hypequery_request_id: id },
      { type: "tool_result", tool_use_id: "b", content: "Unknown measure", is_error: true },
    ]);
    expect(storedRequestId((content as object[])[0]!)).toBe(id);
    expect(storedRequestId((content as object[])[1]!)).toBeUndefined();
    expect(withRequestIds("hello", new Map([["a", id]]))).toBe("hello");
  });

  it("keeps why a query failed on its result, and sends it to the model without the key", () => {
    const failure = { category: "input-invalid", code: "HQ_FIELD_UNKNOWN", requestId: id };
    const content = withRequestIds(
      [{ type: "tool_result", tool_use_id: "b", content: "{}", is_error: true }],
      new Map(),
      new Map([["b", failure]]),
    );
    const block = (content as object[])[0]!;
    expect(storedFailure(block)).toEqual(failure);
    expect(storedRequestId(block)).toBeUndefined();
    expect(modelHistory({ role: "user", content })).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "b", content: "{}", is_error: true }],
    });
    // Only its string fields are read back.
    expect(storedFailure({ hypequery_query_failure: { code: 7, category: "cancelled" } })).toEqual({
      category: "cancelled",
    });
    expect(storedFailure({ hypequery_query_failure: "HQ_X" })).toBeUndefined();
  });

  it("sends stored turns to the model without the app's key", () => {
    const stored = {
      role: "user",
      content: withRequestIds(
        [{ type: "tool_result", tool_use_id: "a", content: "{}" }],
        new Map([["a", id]]),
      ),
    };
    expect(modelHistory(stored)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "a", content: "{}" }],
    });
    // The stored turn itself is untouched.
    expect(storedRequestId((stored.content as object[])[0]!)).toBe(id);
    expect(modelHistory({ role: "assistant", content: "text" })).toEqual({
      role: "assistant",
      content: "text",
    });
  });
});
