"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "./error-message";

/**
 * What a component reads when it mounts. `data` is undefined until the first
 * read answers, and is kept while a later one runs or fails. Only the latest
 * read counts, so a slow older answer never replaces a newer one.
 *
 * `read` runs again when it changes, so keep it stable (module level, or
 * `useCallback`).
 */
export function useLoaded<T>(
  read: () => Promise<T>,
  { enabled = true, fallback }: { enabled?: boolean; fallback?: string } = {},
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const run = useCallback(async () => {
    const id = ++latest.current;
    try {
      const loaded = await read();
      if (id !== latest.current) return;
      setData(() => loaded);
      setError(null);
    } catch (failure) {
      if (id === latest.current) setError(errorMessage(failure, fallback));
    }
  }, [read, fallback]);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set once the read answers
    void run();
    return () => {
      latest.current += 1;
    };
  }, [enabled, run]);

  const reload = useCallback(() => {
    setError(null);
    return run();
  }, [run]);

  return { data, setData, error, reload };
}
