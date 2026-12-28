import { describe, expect, it } from "vitest";
import { initialSetup, setupPhase, setupReducer, type SetupEvent } from "./setup-phase";

const facts = {
  described: true,
  running: false,
  analysed: false,
  asking: false,
  started: false,
};
const after = (...events: SetupEvent[]) => events.reduce(setupReducer, initialSetup);

describe("setup phase", () => {
  it("moves undescribed → described → analysing → analysed", () => {
    expect(setupPhase({ ...facts, described: false }, initialSetup).kind).toBe("undescribed");
    expect(setupPhase(facts, initialSetup).kind).toBe("described");
    expect(setupPhase(facts, after({ type: "save-tables" }))).toEqual({
      kind: "analysing",
      saving: true,
    });
    const started = after({ type: "save-tables" }, { type: "analysis-started" });
    expect(setupPhase({ ...facts, running: true }, started).kind).toBe("analysing");
    expect(setupPhase({ ...facts, running: true, analysed: true }, started).kind).toBe("analysed");
  });

  it("asks first when the evidence can't settle something, and never asks twice", () => {
    const ready = { ...facts, running: true, analysed: true, asking: true };
    expect(setupPhase(ready, initialSetup).kind).toBe("questions");
    expect(setupPhase(ready, after({ type: "answer" })).kind).toBe("drafting");
    const failed = after(
      { type: "answer" },
      { type: "draft" },
      {
        type: "fail",
        error: "Could not start the draft.",
        retry: "draft",
      },
    );
    expect(setupPhase(ready, failed)).toEqual({
      kind: "failed",
      error: "Could not start the draft.",
      retry: "draft",
    });
  });

  it("leaves analysed once drafting starts, so the auto-draft fires once", () => {
    const ready = { ...facts, running: true, analysed: true };
    expect(setupPhase(ready, after({ type: "draft" }))).toEqual({ kind: "drafting", saving: true });
    expect(setupPhase(ready, after({ type: "draft" }, { type: "draft-sent" }))).toEqual({
      kind: "drafting",
      saving: false,
    });
    // A failed draft stays failed until Try again, never back to "analysed".
    const failed = after({ type: "draft" }, { type: "fail", error: "x", retry: "draft" });
    expect(setupPhase(ready, failed).kind).toBe("failed");
    expect(setupPhase(ready, setupReducer(failed, { type: "draft" })).kind).toBe("drafting");
  });

  it("is started once the conversation or the model has begun, whatever setup was doing", () => {
    const failed = after({ type: "fail", error: "x", retry: "analyse" });
    expect(setupPhase({ ...facts, started: true }, failed).kind).toBe("started");
  });
});
