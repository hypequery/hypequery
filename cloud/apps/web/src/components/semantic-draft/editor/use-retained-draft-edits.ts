"use client";
import { useRef, useState } from "react";
import {
  clearPendingEdits,
  readPendingEdits,
  retainPendingEdits,
} from "@/lib/semantic-draft/client/pending-edits";

/** Keep the reviewed baseline with the inputs: recovery never rebases local edits. */
export function useRetainedDraftEdits<T>(
  draftId: string,
  initial: () => T,
  dirty: (value: T) => boolean,
) {
  const [value, setValue] = useState<T>(() =>
    typeof window === "undefined" ? initial() : (readPendingEdits<T>(draftId) ?? initial()),
  );
  // The latest value, so back-to-back updates (fast typing, a save finishing) never start from a stale one.
  const latest = useRef(value);
  const replace = (update: T | ((current: T) => T)) => {
    const current = latest.current;
    const next = typeof update === "function" ? (update as (current: T) => T)(current) : update;
    latest.current = next;
    if (dirty(next)) retainPendingEdits(draftId, next);
    else clearPendingEdits(draftId, current);
    setValue(next);
  };
  return [value, replace] as const;
}
