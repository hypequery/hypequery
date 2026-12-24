// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { TOOL_ACTIVITY } from "@/lib/chat/activity";
import { useDashboardPane } from "./use-dashboard-pane";

const BUILDING = TOOL_ACTIVITY.create_analysis ?? "Building a dashboard";

const change = (revision: number) => ({
  action: "updated" as const,
  dashboardId: "d1",
  title: "Revenue",
  revision,
  summary: [],
});

type Props = { enabled: boolean; busy: boolean; activity: string | null };

function setup(initial: Props) {
  return renderHook((props: Props) => useDashboardPane(props), { initialProps: initial });
}

describe("when the chat's dashboard pane opens", () => {
  it("opens a skeleton while the assistant builds, then the dashboard it built", () => {
    const { result, rerender } = setup({ enabled: true, busy: false, activity: null });
    expect(result.current.pane).toBeNull();
    rerender({ enabled: true, busy: true, activity: BUILDING });
    expect(result.current.pane).toEqual({ id: null });
    act(() => result.current.onDashboard({ ...change(1), action: "created" }));
    expect(result.current.pane).toEqual({ id: "d1", revision: 1 });
    act(() => result.current.onDashboard(change(2)));
    expect(result.current.pane).toEqual({ id: "d1", revision: 2 });
  });

  it("stays closed until the chat changes a dashboard again", () => {
    const { result, rerender } = setup({ enabled: true, busy: true, activity: null });
    act(() => result.current.onDashboard(change(1)));
    act(() => result.current.close());
    expect(result.current.pane).toBeNull();
    // A next turn that only answers a question leaves it closed.
    rerender({ enabled: true, busy: false, activity: null });
    rerender({ enabled: true, busy: true, activity: null });
    expect(result.current.pane).toBeNull();
    act(() => result.current.onDashboard(change(2)));
    expect(result.current.pane).toEqual({ id: "d1", revision: 2 });
  });

  it("opens on a dashboard from the start, from its page's Edit with chat", () => {
    const { result } = renderHook(() =>
      useDashboardPane({ enabled: true, busy: false, activity: null, initial: "d7" }),
    );
    expect(result.current.pane).toEqual({ id: "d7", revision: 0 });
  });

  it("opens from a change card and reloads after an undo", () => {
    const { result } = setup({ enabled: true, busy: false, activity: null });
    act(() => result.current.open("d1", 3));
    expect(result.current.pane).toEqual({ id: "d1", revision: 3 });
    act(() => result.current.reload());
    expect(result.current.pane).toEqual({ id: "d1", revision: 4 });
  });

  it("opens a dashboard the assistant was asked to open (open_analysis)", () => {
    const { result } = setup({ enabled: true, busy: true, activity: null });
    act(() => result.current.onDashboard({ ...change(5), action: "opened" }));
    expect(result.current.pane).toEqual({ id: "d1", revision: 5 });
  });

  it("leaves a dashboard already shown as it is when asked to open it: no reload", () => {
    const { result } = renderHook(() =>
      useDashboardPane({ enabled: true, busy: true, activity: null, initial: "d1" }),
    );
    act(() => result.current.onDashboard({ ...change(5), action: "opened" }));
    expect(result.current.pane).toEqual({ id: "d1", revision: 0 });
    // Closed, it opens again on the same revision.
    act(() => result.current.close());
    act(() => result.current.onDashboard({ ...change(5), action: "opened" }));
    expect(result.current.pane).toEqual({ id: "d1", revision: 0 });
    // A change still reloads it.
    act(() => result.current.onDashboard(change(6)));
    expect(result.current.pane).toEqual({ id: "d1", revision: 6 });
  });

  it("follows every change in one turn: built one, then opened the one shown before", () => {
    const { result } = renderHook(() =>
      useDashboardPane({ enabled: true, busy: true, activity: null, initial: "d1" }),
    );
    // Both arrive in one turn, before a render: neither may read a stale pane.
    act(() => {
      result.current.onDashboard({ ...change(1), action: "created", dashboardId: "d2" });
      result.current.onDashboard({ ...change(5), action: "opened" });
    });
    expect(result.current.pane).toEqual({ id: "d1", revision: 5 });
  });

  it("never opens beside a dashboard's own chat", () => {
    const { result } = setup({
      enabled: false,
      busy: true,
      activity: BUILDING,
    });
    act(() => result.current.onDashboard(change(1)));
    expect(result.current.pane).toBeNull();
  });
});
