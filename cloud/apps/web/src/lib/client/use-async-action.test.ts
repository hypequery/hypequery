// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useAsyncAction } from "./use-async-action";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("useAsyncAction", () => {
  it("runs once at a time, and resolves the task's value", async () => {
    const { result } = renderHook(() => useAsyncAction());
    const task = deferred<string>();
    let first!: Promise<string | undefined>;
    let second!: Promise<string | undefined>;
    act(() => {
      first = result.current.run(() => task.promise);
      second = result.current.run(async () => "twice");
    });
    expect(result.current.status).toBe("running");
    expect(await second).toBeUndefined();
    await act(async () => task.resolve("done"));
    expect(await first).toBe("done");
    expect(result.current.status).toBe("idle");
  });

  it("ends running and keeps the message when the task throws", async () => {
    const { result } = renderHook(() => useAsyncAction({ fallback: "Could not save." }));
    await act(() =>
      result.current.run(async () => {
        throw new Error("Name taken.");
      }),
    );
    expect(result.current).toMatchObject({ status: "error", running: false, error: "Name taken." });
    await act(() =>
      result.current.run(async () => {
        throw "not an Error";
      }),
    );
    expect(result.current.error).toBe("Could not save.");
    act(() => result.current.reset());
    expect(result.current.status).toBe("idle");
  });

  it("tracks keys separately, so one row finishing doesn't unlock another", async () => {
    const { result } = renderHook(() => useAsyncAction());
    const a = deferred();
    const b = deferred();
    act(() => {
      void result.current.run(() => a.promise, { key: "a" });
      void result.current.run(() => b.promise, { key: "b" });
    });
    await act(async () => a.resolve());
    expect(result.current.isRunning("a")).toBe(false);
    expect(result.current.isRunning("b")).toBe(true);
    expect(result.current.running).toBe(true);
    await act(async () => b.resolve());
    expect(result.current.running).toBe(false);
  });

  it("stops updating after unmount", async () => {
    const { result, unmount } = renderHook(() => useAsyncAction());
    const task = deferred();
    let run!: Promise<unknown>;
    act(() => {
      run = result.current.run(() => task.promise);
    });
    unmount();
    task.reject(new Error("late"));
    await expect(run).resolves.toBeUndefined();
  });
});
