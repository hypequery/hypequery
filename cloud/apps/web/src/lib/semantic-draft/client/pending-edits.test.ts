import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPendingEdits,
  pendingDraftIds,
  readPendingEdits,
  retainPendingEdits,
  subscribePendingEdits,
} from "./pending-edits";

beforeEach(() => vi.stubGlobal("window", new EventTarget()));
afterEach(() => {
  for (const id of JSON.parse(pendingDraftIds() || "[]")) retainPendingEdits(id, undefined);
  vi.unstubAllGlobals();
});

describe("tab-local draft recovery", () => {
  it("recovers dataset selection, edits and the original revision after editor unmount", () => {
    const local = {
      datasetName: "orders",
      baseline: { revision: 3, edits: [] },
      edits: [{ name: "sales" }],
    };
    retainPendingEdits("draft-a", local);
    // Navigation unmounts the component, but does not discard this tab's edits.
    expect(readPendingEdits("draft-a")).toBe(local);
    expect(readPendingEdits("draft-b")).toBeUndefined();
    expect(pendingDraftIds()).toBe('["draft-a"]');
    clearPendingEdits("draft-a", local);
    expect(readPendingEdits("draft-a")).toBeUndefined();
  });

  it("keeps unload protection until every draft has been saved or discarded", () => {
    retainPendingEdits("a", {});
    retainPendingEdits("b", {});
    const warned = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(warned()).toBe(true);
    clearPendingEdits("a", readPendingEdits("a"));
    expect(warned()).toBe(true);
    clearPendingEdits("b", readPendingEdits("b"));
    expect(warned()).toBe(false);
  });

  it("does not let a late save cleanup erase newer edits after returning to a draft", () => {
    const saving = { revision: 3, edits: ["old"] };
    const newer = { revision: 3, edits: ["new"] };
    retainPendingEdits("draft", saving);
    retainPendingEdits("draft", newer);
    clearPendingEdits("draft", saving);
    expect(readPendingEdits("draft")).toBe(newer);
    clearPendingEdits("draft", newer);
    expect(pendingDraftIds()).toBe("");
  });

  it("notifies recovery links and stops notifying unmounted subscribers", () => {
    const changed = vi.fn();
    const stop = subscribePendingEdits(changed);
    retainPendingEdits("draft", {});
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    retainPendingEdits("draft", undefined);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
