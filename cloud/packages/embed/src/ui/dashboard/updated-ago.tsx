"use client";

import { useEffect, useState } from "react";

/** The clock, re-read every half minute after hydration; null on the server. */
export function useNow() {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const interval = window.setInterval(update, 30_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}

/** "just now", "4 min ago", "3 h ago", "2 d ago". */
export function ago(at: number, now: number | null) {
  const seconds = now === null ? 0 : Math.max(0, Math.round((now - at) / 1_000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function UpdatedAgo({ at }: { at: number }) {
  const now = useNow();
  return <span aria-live="polite">Updated {ago(at, now)}</span>;
}
