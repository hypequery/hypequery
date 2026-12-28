"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const WAKE_PATH = "/api/clickhouse/connection/wake";
/** A ping still running after this long is a service waking up: say so. */
export const WAKING_AFTER_MS = 2_500;
/** Back on the tab after this long: ClickHouse Cloud may have idled since (15 min by default). */
export const REFRESH_AFTER_MS = 10 * 60_000;
/** Retries while ClickHouse can't be reached, the last repeating. */
export const RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000] as const;

export type ClickHouseWakeView = "hidden" | "waking" | "unreachable" | "rejected" | "unavailable";

export type ClickHouseWakeState = {
  readonly view: ClickHouseWakeView;
  readonly message?: string;
  /** A ping is running (a retry, while a failure is shown). */
  readonly checking: boolean;
};

const FAILURES = new Set<ClickHouseWakeView>(["unreachable", "rejected", "unavailable"]);

export function isWakeFailure(view: ClickHouseWakeView) {
  return FAILURES.has(view);
}

/**
 * Pings the project's ClickHouse when the app opens, which also wakes an idle
 * ClickHouse Cloud service before the first chart or question needs it.
 * Pings again on returning to the tab after a while, and retries with backoff
 * while it can't be reached. It never pings on a timer while all is well, so
 * an open tab doesn't keep the service from idling.
 */
export function useClickHouseWake(enabled: boolean) {
  // The first ping starts on mount; a retry marks itself as checking when asked.
  const [state, setState] = useState<ClickHouseWakeState>({ view: "hidden", checking: enabled });
  const [attempt, setAttempt] = useState(0);
  const lastSettled = useRef<number | null>(null);
  const failures = useRef(0);
  const current = useRef(state);
  useEffect(() => {
    current.current = state;
  }, [state]);
  // Returning to the tab fires both `visibilitychange` and `focus`: one ping.
  const lastRetry = useRef(0);

  const retry = useCallback(() => {
    lastRetry.current = Date.now();
    setState((previous) => ({ ...previous, checking: true }));
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const waking = setTimeout(() => {
      setState((previous) =>
        previous.view === "hidden" ? { view: "waking", checking: true } : previous,
      );
    }, WAKING_AFTER_MS);

    fetch(WAKE_PATH, { cache: "no-store", signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { status?: unknown; message?: unknown } | null) => {
        lastSettled.current = Date.now();
        const status =
          typeof body?.status === "string" ? (body.status as ClickHouseWakeView) : null;
        if (status && FAILURES.has(status)) {
          failures.current += 1;
          setState({
            view: status,
            checking: false,
            ...(typeof body?.message === "string" ? { message: body.message } : {}),
          });
          return;
        }
        // Reachable, nothing to ping, or our own route failed: never claim
        // ClickHouse is down on a guess.
        failures.current = 0;
        setState({ view: "hidden", checking: false });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        lastSettled.current = Date.now();
        setState({ view: "hidden", checking: false });
      })
      .finally(() => clearTimeout(waking));

    return () => {
      controller.abort();
      clearTimeout(waking);
    };
  }, [enabled, attempt]);

  // While ClickHouse can't be reached, keep trying, so the banner clears itself.
  useEffect(() => {
    if (!enabled || !FAILURES.has(state.view) || state.checking) return;
    const delay =
      RETRY_DELAYS_MS[Math.min(failures.current - 1, RETRY_DELAYS_MS.length - 1)] ??
      RETRY_DELAYS_MS[0];
    const timer = setTimeout(() => {
      if (document.visibilityState === "visible") retry();
    }, delay);
    return () => clearTimeout(timer);
  }, [enabled, state.view, state.checking, retry]);

  // Coming back to the tab: retry a failure now, or wake a service that may have idled.
  useEffect(() => {
    if (!enabled) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible" || current.current.checking) return;
      if (Date.now() - lastRetry.current < 2_000) return;
      const stale =
        lastSettled.current !== null && Date.now() - lastSettled.current > REFRESH_AFTER_MS;
      if (FAILURES.has(current.current.view) || stale) retry();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [enabled, retry]);

  return { ...state, retry };
}
