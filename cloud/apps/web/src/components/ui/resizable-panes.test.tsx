// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ResizablePanes } from "./resizable-panes";

const labels = { first: "Chat", second: "Trace", separator: "Resize" };

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

describe("resizable panes", () => {
  it("keeps the width per pane key, within 30–70%", () => {
    const { unmount } = render(
      <ResizablePanes
        split
        first={<p>Chat</p>}
        second={<p>Trace</p>}
        labels={labels}
        storageKey="test:panes"
        defaultWidth={42}
      />,
    );
    const divider = screen.getByRole("separator", { name: "Resize" });
    expect(divider.getAttribute("aria-valuenow")).toBe("42");
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(divider.getAttribute("aria-valuenow")).toBe("47");
    expect(window.localStorage.getItem("test:panes")).toBe("47");
    unmount();
    // A reload keeps it.
    render(
      <ResizablePanes
        split
        first={<p>Chat</p>}
        second={<p>Trace</p>}
        labels={labels}
        storageKey="test:panes"
        defaultWidth={42}
      />,
    );
    const again = screen.getByRole("separator", { name: "Resize" });
    expect(again.getAttribute("aria-valuenow")).toBe("47");
    fireEvent.keyDown(again, { key: "End" });
    fireEvent.keyDown(again, { key: "ArrowRight" });
    expect(again.getAttribute("aria-valuenow")).toBe("70");
  });

  it("clamps a kept width that is out of bounds", () => {
    window.localStorage.setItem("test:panes", "95");
    render(
      <ResizablePanes
        split
        first={<p>Chat</p>}
        second={<p>Trace</p>}
        labels={labels}
        storageKey="test:panes"
      />,
    );
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("70");
  });

  it("keeps the first pane mounted when the second opens and closes", () => {
    const first = <input aria-label="Composer" />;
    const { rerender } = render(
      <ResizablePanes split={false} first={first} second={null} labels={labels} />,
    );
    const composer = screen.getByRole("textbox", { name: "Composer" });
    fireEvent.change(composer, { target: { value: "half typed" } });
    rerender(<ResizablePanes split first={first} second={<p>Trace</p>} labels={labels} />);
    expect(screen.getByRole("textbox", { name: "Composer" })).toBe(composer);
    expect((composer as HTMLInputElement).value).toBe("half typed");
    rerender(<ResizablePanes split={false} first={first} second={null} labels={labels} />);
    expect(screen.getByRole("textbox", { name: "Composer" })).toBe(composer);
    expect(screen.queryByRole("separator")).toBeNull();
  });
});
