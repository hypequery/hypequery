// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  UNSAVED_CHANGES_MESSAGE,
  confirmLeavingUnsaved,
  hasUnsavedChanges,
  sameDraftPage,
  useUnsavedChangesGuard,
} from "./use-unsaved-changes-guard";

function Editor({ unsaved, href = "/chat?draft=d1" }: { unsaved: boolean; href?: string }) {
  useUnsavedChangesGuard(unsaved, { stays: sameDraftPage });
  return (
    <a
      href={href}
      onClick={(event) => {
        // Stands in for Next's <Link>: it navigates unless something prevented it.
        if (!event.defaultPrevented) navigated(href);
        event.preventDefault();
      }}
    >
      Leave
    </a>
  );
}
const navigated = vi.fn();
const unload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  navigated.mockClear();
  window.history.replaceState(null, "", "/");
});

describe("useUnsavedChangesGuard", () => {
  it("asks before a reload or closing the tab only while something is unsaved", () => {
    const view = render(<Editor unsaved />);
    expect(unload()).toBe(true);
    view.rerender(<Editor unsaved={false} />);
    expect(unload()).toBe(false);
    view.unmount();
    expect(unload()).toBe(false);
  });

  it("confirms an in-app link while unsaved, and stays when the member cancels", () => {
    window.history.replaceState(null, "", "/datasets?draft=d1");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = render(<Editor unsaved />);
    fireEvent.click(screen.getByRole("link", { name: "Leave" }));
    expect(confirm).toHaveBeenCalledWith(UNSAVED_CHANGES_MESSAGE);
    expect(navigated).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("link", { name: "Leave" }));
    expect(navigated).toHaveBeenCalledWith("/chat?draft=d1");
    // Saved: links just go.
    confirm.mockClear();
    view.rerender(<Editor unsaved={false} />);
    fireEvent.click(screen.getByRole("link", { name: "Leave" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(navigated).toHaveBeenCalledTimes(2);
  });

  it("asks when a link switches draft, never for the editor's own pages", () => {
    window.history.replaceState(null, "", "/datasets?draft=d1");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = render(<Editor unsaved href="/datasets?draft=d1&view=documents&doc=business" />);
    fireEvent.click(screen.getByRole("link", { name: "Leave" }));
    expect(confirm).not.toHaveBeenCalled();
    view.rerender(<Editor unsaved href="/datasets?draft=d2" />);
    fireEvent.click(screen.getByRole("link", { name: "Leave" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(navigated).toHaveBeenCalledOnce();
  });

  it("asks once for a link however many editors are unsaved", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(
      <>
        <Editor unsaved />
        <Editor unsaved />
      </>,
    );
    fireEvent.click(screen.getAllByRole("link", { name: "Leave" })[0]!);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("asks before in-app actions that close the editor", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmLeavingUnsaved()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    render(<Editor unsaved />);
    expect(hasUnsavedChanges()).toBe(true);
    expect(confirmLeavingUnsaved()).toBe(false);
  });
});
