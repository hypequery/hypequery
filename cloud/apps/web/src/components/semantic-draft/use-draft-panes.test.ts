// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraftPanes } from "./use-draft-panes";

const screenIsWide = (matches: boolean) =>
  vi.stubGlobal("matchMedia", () => ({
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a draft's chat and model", () => {
  it("opens the other one beside the first, and does nothing for the one showing", () => {
    screenIsWide(true);
    const { result } = renderHook(() => useDraftPanes("model"));
    act(() => result.current.reveal("model"));
    expect(result.current.split).toBe(false);
    act(() => result.current.reveal("chat"));
    expect(result.current).toMatchObject({ view: "model", split: true });
    act(() => result.current.toggleOther());
    expect(result.current.split).toBe(false);
  });

  it("shows the other one instead on a phone", () => {
    screenIsWide(false);
    const { result } = renderHook(() => useDraftPanes("model"));
    act(() => result.current.reveal("chat"));
    expect(result.current).toMatchObject({ view: "chat", split: false });
  });

  it("switches to the other one and back on a phone", () => {
    screenIsWide(false);
    const { result } = renderHook(() => useDraftPanes("model"));
    act(() => result.current.toggleOther());
    expect(result.current).toMatchObject({ view: "chat", split: false, otherOpen: true });
    act(() => result.current.toggleOther());
    expect(result.current).toMatchObject({ view: "model", split: false, otherOpen: false });
  });

  it("goes back to the page's own pane after a phone is turned wide", () => {
    screenIsWide(false);
    const { result } = renderHook(() => useDraftPanes("model"));
    act(() => result.current.toggleOther());
    screenIsWide(true);
    act(() => result.current.toggleOther());
    expect(result.current).toMatchObject({ view: "model", split: false, otherOpen: false });
  });
});
