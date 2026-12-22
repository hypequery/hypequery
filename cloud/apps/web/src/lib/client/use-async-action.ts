"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type AsyncActionStatus = "idle" | "running" | "error";

const NONE: ReadonlySet<string> = new Set();

/**
 * One button's (or one row's) request as a small state machine: idle,
 * running, or failed with a message. `run` ignores a second call while the
 * same action (or the same `key`, e.g. one member's row) is still running,
 * always ends `running` (even when the task throws), and stops updating once
 * the component has unmounted. A task fails by throwing: an Error's message is
 * shown, anything else shows `fallback`.
 *
 * Use one hook per independent action, so finishing one never unlocks another.
 */
export function useAsyncAction({ fallback = "Something went wrong." } = {}) {
  const [running, setRunning] = useState(NONE);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Runs `task` unless it (or `key`) is already running; resolves its value, or undefined. */
  const run = useCallback(
    async <T>(task: () => Promise<T>, { key = "" }: { key?: string } = {}) => {
      if (inFlight.current.has(key)) return undefined;
      inFlight.current.add(key);
      setRunning(new Set(inFlight.current));
      setError(null);
      try {
        return await task();
      } catch (failure) {
        if (mounted.current)
          setError(failure instanceof Error && failure.message ? failure.message : fallback);
        return undefined;
      } finally {
        inFlight.current.delete(key);
        if (mounted.current) setRunning(new Set(inFlight.current));
      }
    },
    [fallback],
  );

  const reset = useCallback(() => setError(null), []);
  const status: AsyncActionStatus = running.size ? "running" : error ? "error" : "idle";
  return {
    run,
    status,
    running: running.size > 0,
    /** Whether the run for `key` (e.g. one row) is in flight. */
    isRunning: (key: string) => running.has(key),
    /** The keys in flight, oldest first. */
    runningKeys: [...running],
    error,
    reset,
  };
}

export type AsyncAction = ReturnType<typeof useAsyncAction>;
