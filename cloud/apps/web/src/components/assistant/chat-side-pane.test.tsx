// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { ChatSidePane, type SidePaneTab } from "./chat-side-pane";
import { useTracePane } from "./trace/use-trace-pane";

afterEach(cleanup);

/** The pane as Production chat drives it: `?trace=` opens the trace beside a dashboard. */
function Harness({ initialTrace, dashboard }: { initialTrace: string | null; dashboard: boolean }) {
  const trace = useTracePane(initialTrace);
  const [tab, setTab] = useState<SidePaneTab>(initialTrace ? "trace" : "dashboard");
  return (
    <>
      <button type="button" onClick={() => trace.open("toolu_2")}>
        Open another trace
      </button>
      <ChatSidePane
        dashboard={dashboard ? <p>Dashboard content</p> : null}
        trace={trace.target ? <p>Trace of {trace.target.answerId}</p> : null}
        tab={tab}
        onTab={setTab}
        onBack={vi.fn()}
      />
    </>
  );
}

describe("the chat's side pane", () => {
  it("opens on the trace from ?trace= and keeps the dashboard as a tab", () => {
    render(<Harness initialTrace="toolu_1" dashboard />);
    expect(screen.getByRole("tab", { name: "Explain" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Trace of toolu_1")).toBeTruthy();
    // The dashboard stays mounted behind its tab.
    expect(screen.getByText("Dashboard content")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Dashboard" }));
    expect(screen.getByRole("tab", { name: "Dashboard" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("Trace of toolu_1")).toBeTruthy();
  });

  it("shows no tabs when only one thing is open", () => {
    render(<Harness initialTrace="toolu_1" dashboard={false} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("Trace of toolu_1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open another trace" }));
    expect(screen.getByText("Trace of toolu_2")).toBeTruthy();
  });

  it("is the dashboard pane as before when there is no trace", () => {
    render(<Harness initialTrace={null} dashboard />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("Dashboard content")).toBeTruthy();
  });
});
