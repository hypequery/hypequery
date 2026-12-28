// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DocumentWritesNote } from "./document-writes-note";
import { OPEN_DOCUMENT_EVENT } from "@/lib/semantic-draft/client/chat-events";

afterEach(cleanup);

describe("document writes note", () => {
  it("says what was written, with a button that shows each document", () => {
    const opened = vi.fn();
    window.addEventListener(OPEN_DOCUMENT_EVENT, opened);
    render(<DocumentWritesNote documents={["business", "glossary"]} />);
    expect(screen.getByText("Saved to your Business context and Glossary")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View glossary" }));
    expect((opened.mock.calls[0]![0] as CustomEvent).detail).toBe("glossary");
    window.removeEventListener(OPEN_DOCUMENT_EVENT, opened);
  });
  it("shows nothing when the turn wrote no document", () => {
    const { container } = render(<DocumentWritesNote documents={[]} />);
    expect(container.textContent).toBe("");
  });
});
