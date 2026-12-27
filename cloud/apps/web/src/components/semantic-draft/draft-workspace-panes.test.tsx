// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DraftWorkspacePanes } from "./draft-workspace-panes";
afterEach(cleanup);
describe("draft workspace panes", () => {
  it("resizes the shared chat and review panes with the keyboard within bounds", () => {
    render(<DraftWorkspacePanes split chat={<p>Conversation</p>} content={<p>Documents</p>} />);
    expect(screen.getByText("Conversation")).toBeTruthy();
    expect(screen.getByText("Documents")).toBeTruthy();
    const divider = screen.getByRole("separator");
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(divider.getAttribute("aria-valuenow")).toBe("50");
    fireEvent.keyDown(divider, { key: "End" });
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(divider.getAttribute("aria-valuenow")).toBe("70");
    fireEvent.keyDown(divider, { key: "Home" });
    fireEvent.keyDown(divider, { key: "ArrowLeft" });
    expect(divider.getAttribute("aria-valuenow")).toBe("30");
  });
  it("shows only the selected content without split view", () => {
    const { rerender } = render(
      <DraftWorkspacePanes split={false} chat={<p>Conversation</p>} content={null} />,
    );
    expect(screen.getByText("Conversation")).toBeTruthy();
    rerender(
      <DraftWorkspacePanes split={false} chat={<p>Conversation</p>} content={<p>Documents</p>} />,
    );
    expect(screen.queryByText("Conversation")).toBeNull();
    expect(screen.getByText("Documents")).toBeTruthy();
    expect(screen.queryByRole("separator")).toBeNull();
  });
});
