"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export type PollOptions = {
  /** Failed polls retried, with backoff, before the error shows and polling stops. */
  retries?: number;
  /** The first retry waits this long; each later one doubles, up to `maxDelayMs`. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Shown when a failure has no message of its own. */
  errorMessage?: string;
};

/**
 * Polls until told to stop. `poll` does one round (fetch, update state) and
 * returns the delay before the next round, or null when there is nothing more
 * to wait for. A round that throws is retried with backoff; only after
 * `retries` failures in a row does `error` show, and `refresh()` starts again.
 * A new `key` (or null, to pause) restarts it; the newest `poll` is always used.
 */
export function usePoll(
  key: string | null,
  poll: (signal: AbortSignal) => Promise<number | null>,
  {
    retries = 3,
    baseDelayMs = 1_000,
    maxDelayMs = 15_000,
    errorMessage = "Could not check for updates.",
  }: PollOptions = {},
) {
  const latest = useRef(poll);
  useEffect(() => {
    latest.current = poll;
  });
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const tick = async () => {
      try {
        const delay = await latest.current(controller.signal);
        if (controller.signal.aborted) return;
        failures = 0;
        setError(null);
        if (delay !== null) timer = setTimeout(() => void tick(), Math.max(0, delay));
      } catch (failure) {
        if (controller.signal.aborted) return;
        failures++;
        if (failures > retries) {
          setError(failure instanceof Error && failure.message ? failure.message : errorMessage);
          return;
        }
        timer = setTimeout(
          () => void tick(),
          Math.min(maxDelayMs, baseDelayMs * 2 ** (failures - 1)),
        );
      }
    };
    void tick();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, round, retries, baseDelayMs, maxDelayMs, errorMessage]);

  /** Polls again now, clearing an error. */
  const refresh = useCallback(() => {
    setError(null);
    setRound((count) => count + 1);
  }, []);
  return { error, refresh };
}
