// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import { useSetupAnswers } from "./use-setup-answers";

const saved: SetupAnswers = {
  description: "We sell SaaS",
  audiences: ["agents"],
  tables: ["orders"],
  priorityMetrics: "MRR",
  anchor: { metric: "MRR", value: "42000 USD", period: "September", source: "Stripe" },
};
const initial = (answers: SetupAnswers | null = null): DraftState =>
  ({
    deploymentDraftId: "draft-a",
    revision: 4,
    setupAnswers: answers,
    schema: {
      database: "analytics",
      truncated: false,
      tables: [
        { name: "orders", comment: "", supported: true, columns: [] },
        {
          name: "states",
          comment: "",
          supported: true,
          engine: "AggregatingMergeTree",
          columns: [
            {
              name: "users",
              type: "AggregateFunction(quantile(0.9), Float64)",
              comment: "",
              supported: false,
            },
          ],
        },
      ],
    },
  }) as unknown as DraftState;
function useHarness(state: DraftState | null) {
  const [draft, setState] = useState(state);
  const reload = vi.fn().mockResolvedValue(undefined);
  const setup = useSetupAnswers({
    state: draft,
    setState,
    busy: false,
    reload,
  } as unknown as DraftWorkingCopy);
  return { ...setup, draft, setState };
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("setup answer restoration and saving", () => {
  it("restores every field from the loaded draft and does not overwrite it with preselection", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useHarness(null));
    act(() => result.current.setState(initial(saved)));
    expect(result.current.answers).toEqual(saved);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uses safe defaults only for a draft with no saved answers", () => {
    const { result } = renderHook(() => useHarness(initial()));
    expect(result.current.answers.tables).toEqual(["orders"]);
    expect(result.current.answers.priorityMetrics).toBe("");
  });
  it("debounces the entire answer set, advances the revision, and restores it after remount", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ revision: 5, answers: saved }) });
    vi.stubGlobal("fetch", fetch);
    const { result, unmount } = renderHook(() => useHarness(initial()));
    act(() => result.current.setAnswers(saved));
    await act(() => vi.advanceTimersByTimeAsync(499));
    expect(fetch).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ revision: 4, answers: saved });
    expect(fetch.mock.calls[0]![1].headers["x-hypequery-draft-id"]).toBe("draft-a");
    expect(result.current.draft?.revision).toBe(5);
    expect(result.current.dirty).toBe(false);
    const restored = result.current.draft;
    unmount();
    const remounted = renderHook(() => useHarness(restored));
    expect(remounted.result.current.answers).toEqual(saved);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("flushes pending edits before drafting and cancels the duplicate timer save", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ revision: 5, answers: saved }) });
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useHarness(initial()));
    act(() => result.current.setAnswers(saved));
    await act(async () => expect(await result.current.save()).toBe(5));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("on a revision conflict reads the newer revision and saves the local answers on top", async () => {
    const fetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url === "/api/semantic-draft")
        return { ok: true, json: async () => ({ ...initial(null), revision: 9 }) };
      const { revision, answers } = JSON.parse(init!.body!);
      return revision === 9
        ? { ok: true, status: 200, json: async () => ({ revision: 10, answers }) }
        : { ok: false, status: 409, json: async () => ({ error: "Draft changed. Reload first." }) };
    });
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useHarness(initial()));
    act(() => result.current.setAnswers(saved));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/semantic-draft/setup",
      "/api/semantic-draft",
      "/api/semantic-draft/setup",
    ]);
    expect(result.current.error).toBeNull();
    expect(result.current.conflict).toBe(false);
    expect(result.current.draft?.revision).toBe(10);
    expect(result.current.answers).toEqual(saved);
    expect(result.current.dirty).toBe(false);
  });
  it("asks after a second conflict, keeps local input, and does not latch", async () => {
    const fetch = vi.fn(async (url: string) =>
      url === "/api/semantic-draft"
        ? { ok: true, json: async () => ({ ...initial(null), revision: 9 }) }
        : { ok: false, status: 409, json: async () => ({ error: "Draft changed. Reload first." }) },
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useHarness(initial()));
    act(() => result.current.setAnswers(saved));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current.error).toMatch(/Reload first/);
    expect(result.current.conflict).toBe(true);
    expect(result.current.answers).toEqual(saved);
    expect(fetch).toHaveBeenCalledTimes(3);
    // Autosave waits for the member; it never loops.
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(fetch).toHaveBeenCalledTimes(3);
    // An explicit save still tries, and Retry clears the conflict before it does.
    fetch.mockImplementation((async (url: string, init?: { body?: string }) =>
      url === "/api/semantic-draft"
        ? { ok: true, json: async () => ({ ...initial(null), revision: 9 }) }
        : {
            ok: true,
            status: 200,
            json: async () => ({ revision: 10, answers: JSON.parse(init!.body!).answers }),
          }) as never);
    act(() => result.current.retry());
    expect(result.current.conflict).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.error).toBeNull();
    expect(result.current.dirty).toBe(false);
  });
  it("keeps an override passed while another save is in flight", async () => {
    let finish: (value: unknown) => void = () => {};
    const fetch = vi
      .fn()
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockImplementation(async (_url: string, init: { body: string }) => ({
        ok: true,
        json: async () => ({ revision: 6, answers: JSON.parse(init.body).answers }),
      }));
    vi.stubGlobal("fetch", fetch);
    const newer = { ...saved, tables: [] };
    const { result } = renderHook(() => useHarness(initial()));
    act(() => result.current.setAnswers(saved));
    await act(() => vi.advanceTimersByTimeAsync(500));
    let covered: number | null | undefined;
    await act(async () => {
      void result.current.save(newer).then((value) => (covered = value));
    });
    expect(result.current.answers).toEqual(newer);
    await act(async () =>
      finish({ ok: true, json: async () => ({ revision: 5, answers: saved }) }),
    );
    // The save that finished stored other answers, so this one isn't covered yet…
    expect(covered).toBeNull();
    // …and autosave saves the override next.
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ revision: 5, answers: newer });
    expect(result.current.dirty).toBe(false);
  });
});

it("saves an edit once when the loaded answers come back from jsonb with reordered keys", async () => {
  // Postgres jsonb orders keys by length, so a reloaded draft never matches the
  // schema's key order; comparing strings re-saved the same answers forever.
  const reordered = {
    anchor: { value: saved.anchor.value, metric: "MRR", period: "September", source: "Stripe" },
    tables: saved.tables,
    audiences: saved.audiences,
    description: saved.description,
    priorityMetrics: saved.priorityMetrics,
  } as SetupAnswers;
  const edited: SetupAnswers = { ...reordered, description: "We sell SaaS to agencies" };
  const fetch = vi.fn().mockImplementation(async (_url: string, init: { body: string }) => ({
    ok: true,
    // The route returns the answers parsed by the schema, in its key order.
    json: async () => ({ revision: 5, answers: { ...saved, ...JSON.parse(init.body).answers } }),
  }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useHarness(initial(reordered)));
  expect(result.current.dirty).toBe(false);
  act(() => result.current.setAnswers(edited));
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result.current.dirty).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps newer edits typed during an in-flight save and saves them next", async () => {
  let finish: (value: unknown) => void = () => {};
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const newer = { ...saved, priorityMetrics: "MRR and churn" };
  const fetch = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ revision: 6, answers: newer }) });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useHarness(initial()));
  act(() => result.current.setAnswers(saved));
  await act(() => vi.advanceTimersByTimeAsync(500));
  act(() => result.current.setAnswers(newer));
  await act(async () => finish({ ok: true, json: async () => ({ revision: 5, answers: saved }) }));
  expect(result.current.answers).toEqual(newer);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ revision: 5, answers: newer });
  expect(result.current.dirty).toBe(false);
});

it("keeps local edits when an explicit reload fails", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: false });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useHarness(initial()));
  act(() => result.current.setAnswers(saved));
  await act(async () => result.current.reload());
  expect(result.current.answers).toEqual(saved);
  expect(result.current.error).toMatch(/Could not reload/);
});

it("does not carry local setup answers into a different draft", () => {
  const { result } = renderHook(() => useHarness(initial()));
  act(() => result.current.setAnswers(saved));
  act(() => result.current.setState({ ...initial(), deploymentDraftId: "draft-b" }));
  expect(result.current.answers.description).toBe("");
  expect(result.current.dirty).toBe(false);
});
