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
  let sent!: ReturnType<typeof result.current.flagged.message>;
  act(() => {
    sent = result.current.flagged.message("Use net revenue");
  });
  expect(sent).toEqual([
    "Wrong field. Use net revenue",
    {
      flag: { answerId: "a1", partId: "measure:revenue", reason: "Wrong field" },
      typed: "Use net revenue",
      onReturned: expect.any(Function),
    },
  ]);
  expect(result.current.flagged.step).toBeNull();
  // The trace stays open on the step.
  expect(result.current.pane.target).toEqual({ answerId: "a1", partId: "measure:revenue" });

  // The message came back unsent: the step is flagged again, for the same reason.
  act(() => sent[1].onReturned?.());
  expect(result.current.flagged.step).toMatchObject({ answerId: "a1", partId: "measure:revenue" });
  expect(result.current.flagged.reason).toBe("Wrong field");
});

it("starts the next flagged answer without the last one's reason", () => {
  const { result } = setup();
  act(() => result.current.pane.open("a1", { flagging: true }));
  act(() => result.current.flagged.setReason("Wrong time range"));
  expect(result.current.flagged.reason).toBe("Wrong time range");
  act(() => result.current.pane.open("a2", { flagging: true }));
  expect(result.current.flagged.reason).toBeNull();
});
