// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useFlaggedStep } from "./use-flagged-step";
import { useTracePane } from "./use-trace-pane";

const setup = () =>
  renderHook(() => {
    const pane = useTracePane();
    return { pane, flagged: useFlaggedStep(pane) };
  });

it("sends the reason with the flag, then stops flagging", () => {
  const { result } = setup();
  act(() => result.current.pane.open("a1", { partId: "measure:revenue", flagging: true }));
  act(() => result.current.flagged.setReason("Wrong field"));
  let sent: unknown;
  act(() => {
    sent = result.current.flagged.message("Use net revenue");
  });
  expect(sent).toEqual([
    "Wrong field. Use net revenue",
    { flag: { answerId: "a1", partId: "measure:revenue", reason: "Wrong field" } },
  ]);
  expect(result.current.flagged.step).toBeNull();
  // The trace stays open on the step.
  expect(result.current.pane.target).toEqual({ answerId: "a1", partId: "measure:revenue" });
});

it("starts the next flagged answer without the last one's reason", () => {
  const { result } = setup();
  act(() => result.current.pane.open("a1", { flagging: true }));
  act(() => result.current.flagged.setReason("Wrong time range"));
  expect(result.current.flagged.reason).toBe("Wrong time range");
  act(() => result.current.pane.open("a2", { flagging: true }));
  expect(result.current.flagged.reason).toBeNull();
});
