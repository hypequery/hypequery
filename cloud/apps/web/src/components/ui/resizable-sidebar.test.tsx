// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ResizableSidebar, SidebarToggle } from "./resizable-sidebar";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("a collapsible sidebar", () => {
  it("collapses and opens again from a toggle placed in a header, not one in the page", () => {
    render(
      <>
        <SidebarToggle storageKey="test-model-sidebar" label="Data model sidebar" />
        <ResizableSidebar storageKey="test-model-sidebar" label="Data model sidebar">
          <p>Datasets</p>
        </ResizableSidebar>
      </>,
    );
    const sidebar = screen.getByRole("complementary", { name: "Data model sidebar" });
    fireEvent.keyDown(screen.getByRole("separator"), { key: "Enter" });
    expect(sidebar.hasAttribute("inert")).toBe(true);
    // One control, the header's: the sidebar leaves nothing of its own at the page edge.
    expect(screen.getAllByRole("button", { name: "Expand data model sidebar" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Expand data model sidebar" }));
    expect(sidebar.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("button", { name: "Collapse data model sidebar" })).toBeTruthy();
  });
});
