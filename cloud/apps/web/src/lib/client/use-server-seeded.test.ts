// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useServerSeeded, type ServerSeed } from "./use-server-seeded";

const describeError = (error: unknown) => (error instanceof Error ? error.message : "Failed.");

function seeded(
  initial: ServerSeed<string> | undefined,
  load: (signal: AbortSignal) => Promise<string>,
) {
  return renderHook(({ id }) => useServerSeeded(id, initial, load, describeError), {
    initialProps: { id: "a" },
  });
}

describe("useServerSeeded", () => {
  it("shows the server's copy without fetching, and fetches on refresh", async () => {
    const load = vi.fn(async () => "fresh");
    const { result } = seeded({ value: "seed" }, load);
    expect(result.current.current).toEqual({ value: "seed" });
    expect(result.current.key).toBe("a:0");
    expect(load).not.toHaveBeenCalled();

    act(() => result.current.refresh());
    // A refresh's answer is its own: nothing for it until it loads; the last value stays.
    expect(result.current.current).toBeNull();
    expect(result.current.value).toBe("seed");
    await waitFor(() => expect(result.current.current).toEqual({ value: "fresh" }));
    expect(result.current.key).toBe("a:1");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("fetches at once with no server copy, and keeps a server error as the answer", async () => {
    const load = vi.fn(async () => "loaded");
    const { result } = seeded(undefined, load);
    await waitFor(() => expect(result.current.current).toEqual({ value: "loaded" }));

    const failed = seeded({ error: "Not found." }, load);
    expect(failed.result.current.current).toEqual({ error: "Not found." });
    expect(failed.result.current.error).toBe("Not found.");
  });

  it("aborts the load for a key that changed, and never shows its answer", async () => {
    const signals: AbortSignal[] = [];
    const answers: ((value: string) => void)[] = [];
    const load = (signal: AbortSignal) =>
      new Promise<string>((resolve) => {
        signals.push(signal);
        answers.push(resolve);
      });
    const { result, rerender } = seeded(undefined, load);
    rerender({ id: "b" });
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => answers[0]!("for a"));
    expect(result.current.value).toBeNull();
    await act(async () => answers[1]!("for b"));
    expect(result.current.current).toEqual({ value: "for b" });
    expect(result.current.key).toBe("b:0");
  });

  it("keeps the last value through a failed load, until a load succeeds", async () => {
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error("Offline.");
      return "back";
    });
    const { result } = seeded({ value: "seed" }, load);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.current).toEqual({ error: "Offline." }));
    expect(result.current.value).toBe("seed");
    expect(result.current.error).toBe("Offline.");

    fail = false;
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.current).toEqual({ value: "back" }));
    expect(result.current.error).toBeNull();
  });

  it("replaces the value shown with a local change", () => {
    const { result } = seeded({ value: "seed" }, async () => "unused");
    act(() => result.current.set((value) => `${value}!`));
    expect(result.current.current).toEqual({ value: "seed!" });
    act(() => result.current.set("next"));
    expect(result.current.value).toBe("next");
  });
});
