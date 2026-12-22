// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryError, QueryRefusalContext, type QueryRefusal } from "./query-error";

afterEach(cleanup);

describe("query error: a host's own view of a refusal", () => {
  it("shows what the host renders, in place of the message and Try again", () => {
    const renderRefusal = vi.fn((refusal: QueryRefusal) =>
      refusal.code === "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED" ? <p>Upgrade</p> : null,
    );
    render(
      <QueryRefusalContext.Provider value={renderRefusal}>
        <QueryError
          message="Used up."
          code="HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED"
          onRetry={() => {}}
          height={200}
        />
      </QueryRefusalContext.Provider>,
    );
    expect(screen.getByText("Upgrade")).toBeTruthy();
    expect(screen.queryByText("Used up.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(renderRefusal).toHaveBeenCalledWith({
      message: "Used up.",
      code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      compact: false,
    });
  });

  it("keeps the standard view when the host passes, and without a host", () => {
    render(
      <QueryRefusalContext.Provider value={() => null}>
        <QueryError message="Too slow." onRetry={() => {}} />
      </QueryRefusalContext.Provider>,
    );
    expect(screen.getByText("Too slow.")).toBeTruthy();
    cleanup();
    render(<QueryError message="Too slow." onRetry={() => {}} compact />);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
