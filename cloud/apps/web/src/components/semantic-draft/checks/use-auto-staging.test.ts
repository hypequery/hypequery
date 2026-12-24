// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const changes = vi.hoisted(() => ({ count: 1 }));
vi.mock("@/lib/semantic-draft/review/change-set", () => ({ changeCount: () => changes.count }));

import { AUTO_STAGING_DELAY_MS, UNREACHABLE_RETRY_MS, useAutoStaging } from "./use-auto-staging";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

const passing = [{ gate: "protocol", ok: true, issues: [] }];
function model(overrides: Record<string, unknown> = {}, state: Record<string, unknown> = {}) {
  return {
    state: {
      deploymentDraftId: "draft-a",
      draft: { datasets: [{ name: "orders" }] },
      savedContract: { datasets: [] },
      everSaved: false,
      gates: passing,
      draftIdentity: "id-1",
      revision: 4,
      schema: { measureConfirmations: [] },
      ...state,
    },
    readOnly: false,
    busy: false,
    checking: false,
    runChecks: vi.fn(async () => ({
      gates: passing,
      draftIdentity: "id-1",
      canPublish: true,
    })),
    doSave: vi.fn(async () => "release-1"),
    ...overrides,
  } as unknown as DraftWorkingCopy;
}

beforeEach(() => {
  vi.useFakeTimers();
  changes.count = 1;
});
afterEach(() => vi.useRealTimers());

describe("saving prepares staging", () => {
  it("validates assisted code models without saving an app release", async () => {
    const working = model({}, { onboardingDeployment: "code" });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(working.runChecks).toHaveBeenCalledOnce();
    expect(working.doSave).not.toHaveBeenCalled();
    expect(result.current.kind).toBe("ready");
  });

  it("stages a saved draft after a pause, quietly", async () => {
    const working = model();
    const { result } = renderHook(() => useAutoStaging(working));
    expect(result.current).toEqual({ kind: "waiting" });
    expect(working.runChecks).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(working.runChecks).toHaveBeenCalledOnce();
    // The editor stays usable while staging saves.
    expect(working.doSave).toHaveBeenCalledWith("id-1", { quiet: true });
  });

  it("waits for edits to pause: a newer save restarts the clock", async () => {
    let working = model();
    const { rerender } = renderHook(({ current }) => useAutoStaging(current), {
      initialProps: { current: working },
    });
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS - 1_000));
    working = model({}, { draftIdentity: "id-2" });
    rerender({ current: working });
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS - 1_000));
    expect(working.runChecks).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(working.runChecks).toHaveBeenCalledOnce();
  });

  it("warns, with a reason, when checks pass but measures can't be verified", async () => {
    const held = [
      {
        dataset: "events",
        measure: "event_count",
        reasons: ["M1: This check exceeds the verification read limits. Confirm it."],
        issueIds: [],
        needsConfirmation: ["M1"],
        confirmable: true,
      },
    ];
    let working = model(
      {
        runChecks: vi.fn(async () => ({
          gates: passing,
          draftIdentity: "id-1",
          canPublish: false,
          heldMeasures: held,
        })),
      },
      { revision: 4 },
    );
    const { result, rerender } = renderHook(({ current }) => useAutoStaging(current), {
      initialProps: { current: working },
    });
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({
      kind: "unverified",
      count: 1,
      reason: "Too much data to check.",
      confirmable: true,
      measures: [
        {
          dataset: "events",
          measure: "event_count",
          reasons: ["M1: This check exceeds the verification read limits. Confirm it."],
        },
      ],
    });
    expect(working.doSave).not.toHaveBeenCalled();
    // Accepted from the chat: the reloaded draft holds nothing now, so staging runs once more
    // (reusing stored checks) and saves. The card's own Accept saves first, so nothing is
    // pending by then.
    working = model(
      {},
      {
        schema: { measureConfirmations: [{ dataset: "events", measure: "event_count" }] },
        heldMeasures: [],
      },
    );
    rerender({ current: working });
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(working.runChecks).toHaveBeenCalledOnce();
    expect(working.doSave).toHaveBeenCalledWith("id-1", { quiet: true });
  });

  it("shows measures the saved draft holds at once, without running the checks", async () => {
    const working = model(
      {},
      {
        heldMeasures: [
          {
            dataset: "events",
            measure: "revenue",
            reasons: ["M2: Too few rows to cross-check the total a second way."],
            confirmable: true,
          },
        ],
      },
    );
    const { result } = renderHook(() => useAutoStaging(working));
    expect(result.current).toMatchObject({ kind: "unverified", count: 1, confirmable: true });
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(working.runChecks).not.toHaveBeenCalled();
    expect(result.current.kind).toBe("unverified");
  });

  it("treats unreachable ClickHouse as a connection failure and tries again", async () => {
    const runChecks = vi
      .fn()
      .mockResolvedValueOnce({
        gates: [
          {
            gate: "execution",
            ok: false,
            unreachable: true,
            issues: [{ path: "$", message: "ClickHouse: Could not resolve the ClickHouse host." }],
          },
        ],
        draftIdentity: "id-1",
        canPublish: false,
      })
      .mockResolvedValue({ gates: passing, draftIdentity: "id-1", canPublish: true });
    const working = model({ runChecks });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({ kind: "unreachable" });
    expect(working.doSave).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(runChecks).toHaveBeenCalledTimes(2);
    expect(working.doSave).toHaveBeenCalledWith("id-1", { quiet: true });
  });

  it("reports failing checks and does not retry until the draft changes", async () => {
    const working = model({
      runChecks: vi.fn(async () => ({
        gates: [{ gate: "execution", ok: false, issues: [] }],
        draftIdentity: "id-1",
        canPublish: false,
      })),
    });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({ kind: "failing", count: 1 });
    expect(working.doSave).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS * 3));
    expect(working.runChecks).toHaveBeenCalledOnce();
  });

  it("says staging couldn't be prepared when the save fails, without retrying", async () => {
    const working = model({ doSave: vi.fn(async () => null) });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({ kind: "error" });
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS * 3));
    expect(working.doSave).toHaveBeenCalledOnce();
  });

  it("does not run ClickHouse checks while the static checks fail", async () => {
    const working = model({}, { gates: [{ gate: "schema", ok: false, issues: [] }] });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS * 2));
    expect(working.runChecks).not.toHaveBeenCalled();
    expect(result.current).toEqual({ kind: "failing", count: 1 });
  });

  it("says staging is ready when nothing changed since it was prepared", () => {
    changes.count = 0;
    const { result } = renderHook(() => useAutoStaging(model({}, { everSaved: true })));
    expect(result.current).toEqual({ kind: "ready" });
  });

  it("does nothing in a read-only draft", async () => {
    const working = model({ readOnly: true });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS * 2));
    expect(working.runChecks).not.toHaveBeenCalled();
    expect(result.current).toEqual({ kind: "idle" });
  });

  it("follows a check run started elsewhere, such as Check again", async () => {
    const held = [
      {
        dataset: "events",
        measure: "event_count",
        reasons: ["M2: Too few distinct rows for an independent sum reconciliation."],
        confirmable: true,
      },
    ];
    const working = model({}, {});
    const { result, rerender } = renderHook(({ current }) => useAutoStaging(current), {
      initialProps: { current: working },
    });
    // A manual run that holds a measure shows it, without staging's own run.
    rerender({
      current: model(
        {
          checked: { gates: passing, draftIdentity: "id-1", canPublish: false, heldMeasures: held },
        },
        {},
      ),
    });
    expect(result.current).toMatchObject({ kind: "unverified", count: 1 });
    // A later manual run that passes saves the staging release.
    const passed = model({
      checked: { gates: passing, draftIdentity: "id-1", canPublish: true },
    });
    rerender({ current: passed });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(passed.doSave).toHaveBeenCalledWith("id-1", { quiet: true });
  });

  it("retries instead of warning when ClickHouse dropped the connection mid-check", async () => {
    const dropped = [
      {
        dataset: "events",
        measure: "event_count",
        reasons: [
          "M1: ClickHouse could not be reached during this check. No verification claim was made.",
        ],
        confirmable: false,
      },
    ];
    const working = model({
      runChecks: vi.fn(async () => ({
        gates: passing,
        draftIdentity: "id-1",
        canPublish: false,
        heldMeasures: dropped,
      })),
    });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({ kind: "unreachable" });
    await act(() => vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(working.runChecks).toHaveBeenCalledTimes(2);
  });

  it("retries a check run that failed outright instead of staying on preparing", async () => {
    const working = model({ runChecks: vi.fn(async () => null) });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({ kind: "unreachable" });
    await act(() => vi.advanceTimersByTimeAsync(UNREACHABLE_RETRY_MS));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(working.runChecks).toHaveBeenCalledTimes(2);
  });

  it("doesn't call ClickHouse unreachable when a newer run stopped staging's", async () => {
    const working = model({ runChecks: vi.fn(async () => ({ aborted: true })) });
    const { result } = renderHook(() => useAutoStaging(working));
    await act(() => vi.advanceTimersByTimeAsync(AUTO_STAGING_DELAY_MS));
    expect(result.current).toEqual({ kind: "waiting" });
    expect(working.doSave).not.toHaveBeenCalled();
  });
});
