// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { AnalysisDocument } from "./lib/document";
import { useVersionPreview } from "./use-version-preview";

const version = (title: string) => ({ title, tiles: [] }) as unknown as AnalysisDocument;

/** Versions whose reads settle when the test says. */
function versions() {
  const reads = new Map<number, PromiseWithResolvers<AnalysisDocument>>();
  return {
    reads,
    source: {
      list: async () => [],
      read: (_id: string, revision: number) => {
        const pending = Promise.withResolvers<AnalysisDocument>();
        reads.set(revision, pending);
        return pending.promise;
      },
    },
  };
}

it("shows only the version last picked, whichever read settles last or fails", async () => {
  const { reads, source } = versions();
  const { result } = renderHook(() => useVersionPreview("d1", source));
  act(() => result.current.toggle());
  act(() => result.current.view(1));
  act(() => result.current.view(2));
  await act(async () => reads.get(2)!.resolve(version("Two")));
  await act(async () => reads.get(1)!.reject(new Error("gone")));
  expect(result.current.viewing?.revision).toBe(2);
  expect(result.current.preview?.title).toBe("Two");
});

it("goes back to the current version when its read fails, and on closing the history", async () => {
  const { reads, source } = versions();
  const { result } = renderHook(() => useVersionPreview("d1", source));
  act(() => result.current.toggle());
  act(() => result.current.view(1));
  await act(async () => reads.get(1)!.reject(new Error("gone")));
  expect(result.current).toMatchObject({ open: true, viewing: null });
  act(() => result.current.view(2));
  act(() => result.current.toggle());
  await act(async () => reads.get(2)!.resolve(version("Two")));
  expect(result.current).toMatchObject({ open: false, viewing: null, preview: null });
});
