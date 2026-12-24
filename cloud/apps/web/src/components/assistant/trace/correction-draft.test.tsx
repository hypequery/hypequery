// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { DraftPicker, useDraftChoice } from "./correction-draft";
import { TraceDraftContext, type TraceDraft } from "./trace-draft-context";

const drafts = [
  { id: "d-new", name: "newest", source: "chat", updatedAt: "2026-11-27T10:00:00Z" },
  { id: "d-open", name: "open-one", source: "chat", updatedAt: "2026-11-01T10:00:00Z" },
];
beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ drafts })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const inDraft: TraceDraft = { draftId: "d-open", onChanged: vi.fn(), onOpen: vi.fn() };
const wrap = (value: TraceDraft | null) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <TraceDraftContext.Provider value={value}>{children}</TraceDraftContext.Provider>;
  };

describe("where a correction from a trace goes", () => {
  it("defaults to the most recent draft on Production", async () => {
    const { result } = renderHook(() => useDraftChoice(), { wrapper: wrap(null) });
    await waitFor(() => expect(result.current.choice).toBe("d-new"));
  });

  it("goes to the draft the trace sits beside, whatever was used last", async () => {
    window.localStorage.setItem("hypequery:correction-draft", "d-new");
    const { result } = renderHook(() => useDraftChoice(), { wrapper: wrap(inDraft) });
    await waitFor(() => expect(result.current.choice).toBe("d-open"));
  });

  it("shows which draft it saves to, with nothing to choose, beside a draft", async () => {
    function Picker() {
      const state = useDraftChoice();
      return <DraftPicker id="x" state={state} />;
    }
    render(<Picker />, { wrapper: wrap(inDraft) });
    expect((await screen.findByText("open-one")).closest("p")?.textContent).toContain(
      "Saving to this draft",
    );
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
