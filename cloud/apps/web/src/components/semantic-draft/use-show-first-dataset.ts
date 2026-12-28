"use client";

import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Calls `show` once, when a draft that loaded without datasets gets its first
 * one. `count` is null until the draft has loaded; a draft that already had
 * datasets then never calls it.
 */
export function useShowFirstDataset(count: number | null, show: () => void) {
  const waiting = useRef<boolean | null>(null);
  const onFirst = useEffectEvent(show);
  useEffect(() => {
    if (count === null) return;
    waiting.current ??= count === 0;
    if (!waiting.current || count === 0) return;
    waiting.current = false;
    onFirst();
  }, [count]);
}
