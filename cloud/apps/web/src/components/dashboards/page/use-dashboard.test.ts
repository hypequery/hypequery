// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { AnalysisDocument } from "@/lib/analyses/document";
import type { DashboardJson, DashboardResult } from "@/lib/dashboards/client";

type Pending = {
  readonly args: unknown[];
  resolve: (result: DashboardResult<DashboardJson>) => void;
};

const calls = vi.hoisted(() => ({
  save: [] as Pending[],
  read: [] as Pending[],
  share: [] as Pending[],
}));

function deferred(list: Pending[]) {
  return (...args: unknown[]) =>
    new Promise<DashboardResult<DashboardJson>>((resolve) => list.push({ args, resolve }));
}

vi.mock("@/lib/dashboards/client", () => ({
  saveDashboard: (...args: unknown[]) => deferred(calls.save)(...args),
  readDashboard: (...args: unknown[]) => deferred(calls.read)(...args),
  setDashboardShared: (...args: unknown[]) => deferred(calls.share)(...args),
  restoreDashboardVersion: vi.fn(),
  duplicateDashboard: vi.fn(),
}));

const { useDashboard } = await import("@hypequery/embed/internal/dashboard");
const { cloudDashboardSource } = await import("./cloud-source");
const source = cloudDashboardSource(true);

afterEach(() => {
  cleanup();
  calls.save.length = 0;
  calls.read.length = 0;
  calls.share.length = 0;
});

const document: AnalysisDocument = {
  version: 1,
  title: "Revenue",
  tiles: [],
  filters: [],
};

const dashboard = (overrides: Partial<DashboardJson> = {}): DashboardJson => ({
  id: "d1",
  title: document.title,
  document,
  revision: 4,
  mine: true,
  shared: false,
  sharedAt: null,
  tags: [],
  createdBy: { id: "u1", name: "Luke" },
  updatedBy: { id: "u1", name: "Luke" },
  createdAt: "2026-10-27T09:00:00.000Z",
  updatedAt: "2026-10-27T09:00:00.000Z",
  ...overrides,
});

/** What the server answers for a save: the document sent, one revision on. */
function answerSave(index: number) {
  const call = calls.save[index]!;
  const [, sent, expected] = call.args as [string, AnalysisDocument, number];
  const value = dashboard({ document: sent, title: sent.title, revision: expected + 1 });
  return act(async () => call.resolve({ ok: true, value }));
}

describe("useDashboard", () => {
  it("queues an edit made while a save runs and saves it on top of the first", async () => {
    const { result } = renderHook(() => useDashboard(dashboard(), source));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.edit({ op: "rename", title: "One" });
    });
    act(() => {
      second = result.current.edit({ op: "set_display", display: null });
    });
    expect(result.current.saving).toBe(true);
    expect(result.current.dashboard.title).toBe("One");
    expect(calls.save).toHaveLength(1);
    await answerSave(0);
    expect(await first).toBe(true);
    await waitFor(() => expect(calls.save).toHaveLength(2));
    // The second edit saves against the revision the first produced, keeping its rename.
    expect(calls.save[1]!.args[2]).toBe(5);
    expect((calls.save[1]!.args[1] as AnalysisDocument).title).toBe("One");
    await answerSave(1);
    expect(await second).toBe(true);
    expect(result.current.saving).toBe(false);
    expect(result.current.dashboard.revision).toBe(6);
  });

  it("keeps every move dropped during a save, in order", async () => {
    const tiles = ["a", "b", "c"].map((id) => ({
      id,
      title: id,
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi" as const, y: ["revenue"] },
    }));
    const { result } = renderHook(() =>
      useDashboard(dashboard({ document: { ...document, tiles } }), source),
    );
    act(() => void result.current.edit({ op: "rename", title: "Busy" }));
    act(() => void result.current.edit({ op: "move_tile", tileId: "a", position: 2 }));
    act(() => void result.current.edit({ op: "move_tile", tileId: "b", position: 2 }));
    expect(result.current.dashboard.document.tiles.map((tile) => tile.id)).toEqual(["c", "a", "b"]);
    await answerSave(0);
    await waitFor(() => expect(calls.save).toHaveLength(2));
    expect((calls.save[1]!.args[1] as AnalysisDocument).tiles.map((tile) => tile.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("runs a refresh after the running save, never restoring an older revision", async () => {
    const { result } = renderHook(() => useDashboard(dashboard(), source));
    act(() => void result.current.edit({ op: "rename", title: "Mine" }));
    let refreshed!: Promise<void>;
    act(() => {
      refreshed = result.current.refresh();
    });
    expect(calls.read).toHaveLength(0);
    await answerSave(0);
    await waitFor(() => expect(calls.read).toHaveLength(1));
    // A read answering with an older revision than the save confirmed is ignored.
    await act(async () => calls.read[0]!.resolve({ ok: true, value: dashboard() }));
    await refreshed;
    expect(result.current.dashboard.revision).toBe(5);
    expect(result.current.dashboard.title).toBe("Mine");
  });

  it("rolls back only the failed change, keeping a share that landed meanwhile", async () => {
    const { result } = renderHook(() => useDashboard(dashboard(), source));
    let saved!: Promise<boolean>;
    act(() => {
      saved = result.current.edit({ op: "rename", title: "Lost" });
    });
    act(() => void result.current.setShared(true));
    await act(async () =>
      calls.share[0]!.resolve({
        ok: true,
        value: dashboard({ shared: true, sharedAt: "2026-11-01T00:00:00.000Z" }),
      }),
    );
    await act(async () =>
      calls.save[0]!.resolve({ ok: false, status: 500, message: "Couldn't save." }),
    );
    expect(await saved).toBe(false);
    expect(result.current.dashboard.title).toBe("Revenue");
    expect(result.current.dashboard.shared).toBe(true);
    expect(result.current.error).toBe("Couldn't save.");
    expect(result.current.status).toBe("error");
  });

  it("holds saving once stale, dropping the edits waiting, until reloaded", async () => {
    const theirs = dashboard({ revision: 7, title: "Ana's" });
    const { result } = renderHook(() => useDashboard(dashboard(), source));
    let waiting!: Promise<boolean>;
    act(() => void result.current.edit({ op: "rename", title: "Mine" }));
    act(() => {
      waiting = result.current.edit({ op: "set_display", display: null });
    });
    await act(async () =>
      calls.save[0]!.resolve({ ok: false, status: 409, message: "Stale", current: theirs }),
    );
    expect(await waiting).toBe(false);
    expect(result.current.stale).toBe(true);
    expect(calls.save).toHaveLength(1);
    expect(await result.current.edit({ op: "rename", title: "Again" })).toBe(false);
    act(() => void result.current.reload());
    expect(result.current.stale).toBe(false);
    expect(result.current.dashboard.revision).toBe(7);
    await waitFor(() => expect(calls.read).toHaveLength(1));
  });
});
