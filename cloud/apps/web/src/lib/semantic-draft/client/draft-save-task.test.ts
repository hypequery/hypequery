import { describe, expect, it, vi } from "vitest";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { retainPendingEdits, readPendingEdits } from "./pending-edits";
import {
  readDraftSave,
  retryDraftSave,
  startDraftSave,
  subscribeDraftSaves,
} from "./draft-save-task";
const saved = { revision: 4 } as DraftState;

describe("navigation-safe draft saves", () => {
  it("serializes writers across editor instances and retains the completed result", async () => {
    const expected = { edits: ["sales"] };
    retainPendingEdits("serial", expected);
    let finish!: (value: DraftState) => void;
    const first = startDraftSave(
      "serial",
      expected,
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    expect(readDraftSave("serial")?.pending).toBe(true);
    const duplicate = vi.fn(async () => saved);
    await startDraftSave("serial", expected, duplicate);
    expect(duplicate).not.toHaveBeenCalled();
    finish(saved);
    await first;
    expect(readPendingEdits("serial")).toBeUndefined();
    expect(readDraftSave("serial")).toMatchObject({ pending: false, result: saved, expected });
  });
  it("never clears inputs recovered and changed after an older request started", async () => {
    const expected = { edits: ["old"] };
    const newer = { edits: ["new"] };
    retainPendingEdits("newer", expected);
    let finish!: (value: DraftState) => void;
    const request = startDraftSave(
      "newer",
      expected,
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    retainPendingEdits("newer", newer);
    finish(saved);
    await request;
    expect(readPendingEdits("newer")).toBe(newer);
    retainPendingEdits("newer", undefined);
  });
  it("keeps failed inputs and conflict details until an explicit retry", async () => {
    const expected = { edits: ["unsaved"] };
    retainPendingEdits("failed", expected);
    const request = vi.fn(async () => {
      throw Object.assign(new Error("Draft changed"), { status: 409 });
    });
    const changed = vi.fn();
    const unsubscribe = subscribeDraftSaves(changed);
    await startDraftSave("failed", expected, request);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readPendingEdits("failed")).toBe(expected);
    const task = readDraftSave("failed")!;
    expect(task.error).toEqual({ message: "Draft changed", status: 409 });
    expect(changed).toHaveBeenCalledTimes(2);
    unsubscribe();
    retryDraftSave("failed", task);
    expect(readDraftSave("failed")).toBeUndefined();
    expect(readPendingEdits("failed")).toBe(expected);
    await startDraftSave("failed", expected, async () => saved);
    expect(readPendingEdits("failed")).toBeUndefined();
  });
});
