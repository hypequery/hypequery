"use client";

import { useEffect, useState } from "react";

/** How long since the last run before coming back to the page reruns the tiles. */
const RERUN_AFTER_MS = 30_000;

/**
 * When the tiles last ran: as the page opened, then at each refresh. They
 * also rerun when the page comes back into view, so numbers are current when
 * looked at.
 */
export function useTileRuns() {
  const [openedAt] = useState(() => Date.now());
  /** When fresh numbers were last asked for: results from before it run again. */
  const [refreshedAt, setRefreshedAt] = useState(0);
  const ranAt = refreshedAt || openedAt;
  useEffect(() => {
    const rerun = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - ranAt >= RERUN_AFTER_MS) setRefreshedAt(Date.now());
    };
    window.addEventListener("focus", rerun);
    document.addEventListener("visibilitychange", rerun);
    return () => {
      window.removeEventListener("focus", rerun);
      document.removeEventListener("visibilitychange", rerun);
    };
  }, [ranAt]);
  return { ranAt, refreshedAt, refresh: () => setRefreshedAt(Date.now()) };
}
