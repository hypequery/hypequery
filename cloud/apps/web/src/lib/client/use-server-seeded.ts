"use client";

import { useCallback, useEffect, useEffectEvent, useState } from "react";

/** What the page loaded on the server: the data, or why it couldn't. */
export type ServerSeed<T> = { readonly value: T } | { readonly error: string };

type Loaded<T> = { readonly key: string; readonly value?: T; readonly error?: string };

/**
 * Data the page loaded on the server, then fetched again in the browser each
 * time `key` changes or `refresh` is called. The server's copy stands for the
 * first key, so it isn't fetched twice; a change of key aborts the load in
 * flight, and a load that was aborted never shows.
 *
 * - `current` is the answer for this key and refresh (its value or its
 *   error), or null while that is loading.
 * - `value` is the last value loaded for any key, kept through later loads and
 *   failures; `error` is the latest failure, until a load succeeds.
 * - `key` names this key and refresh, for state that belongs to one answer.
 * - `set` replaces the value shown, e.g. after a local change.
 */
export function useServerSeeded<T>(
  key: string,
  initial: ServerSeed<T> | undefined,
  load: (signal: AbortSignal) => Promise<T>,
  /** The message for a failed load. */
  describe: (error: unknown) => string,
) {
  const [generation, setGeneration] = useState(0);
  const requestKey = `${key}:${generation}`;
  const [loaded, setLoaded] = useState<Loaded<T> | null>(
    initial ? { key: requestKey, ...initial } : null,
  );
  // The server's copy needs no fetch; every later key or refresh does.
  const [initialKey] = useState(initial ? requestKey : null);
  const fetchFor = useEffectEvent(load);
  const describeFailure = useEffectEvent(describe);

  useEffect(() => {
    if (requestKey === initialKey) return;
    const controller = new AbortController();
    fetchFor(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setLoaded({ key: requestKey, value });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        const error = describeFailure(failure);
        setLoaded((previous) => ({ key: requestKey, value: previous?.value, error }));
      },
    );
    return () => controller.abort();
  }, [requestKey, initialKey]);

  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const set = useCallback(
    (next: T | ((value: T | undefined) => T)) =>
      setLoaded((previous) => ({
        key: requestKey,
        value:
          typeof next === "function"
            ? (next as (value: T | undefined) => T)(previous?.value)
            : next,
        error: previous?.error,
      })),
    [requestKey],
  );

  const answered = loaded?.key === requestKey ? loaded : null;
  const current: { value: T; error?: undefined } | { value?: undefined; error: string } | null =
    answered
      ? answered.error !== undefined
        ? { error: answered.error }
        : { value: answered.value as T }
      : null;
  return {
    key: requestKey,
    current,
    value: loaded?.value ?? null,
    error: loaded?.error ?? null,
    refresh,
    set,
  };
}
