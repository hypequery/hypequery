"use client";

import { useCallback, useState } from "react";

/** What the trace pane shows: an answer, a part of it, and whether a fix is being directed. */
export type TracePaneTarget = {
  readonly answerId: string;
  /** The reading part selected, e.g. from a chip's "This is wrong…". */
  readonly partId?: string | undefined;
  /** Opened to flag a step (thumbs-down, This is wrong…, Report a problem). */
  readonly flagging?: boolean;
};

/**
 * The trace pane's state, beside the dashboard pane's in the same
 * slot: which answer it shows, opened from a card, a step or `?trace=`.
 * Closing keeps it closed until another trace is opened. Its functions are
 * stable, so a source built on them needn't change.
 */
export function useTracePane(initial: string | null = null) {
  const [target, setTarget] = useState<TracePaneTarget | null>(
    initial ? { answerId: initial } : null,
  );
  const open = useCallback(
    (answerId: string, options: Omit<TracePaneTarget, "answerId"> = {}) =>
      setTarget({ answerId, ...options }),
    [],
  );
  const select = useCallback(
    (partId: string | undefined) =>
      setTarget((current) => (current ? { ...current, partId } : current)),
    [],
  );
  const close = useCallback(() => setTarget(null), []);
  return { target, open, select, close };
}
