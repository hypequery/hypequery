"use client";

import { useState } from "react";
import type { useTracePane } from "./use-trace-pane";

/**
 * The step a member is flagging from the trace pane, and the quick reason they
 * picked for it. The reason belongs to that step: flagging another starts
 * without one.
 */
export function useFlaggedStep({
  target,
  open,
}: Pick<ReturnType<typeof useTracePane>, "target" | "open">) {
  const [picked, setPicked] = useState<{
    readonly answerId: string;
    readonly partId: string | undefined;
    readonly reason: string;
  } | null>(null);
  const step = target?.flagging ? target : null;
  const reason =
    step && picked?.answerId === step.answerId && picked.partId === step.partId
      ? picked.reason
      : null;
  /** Stops flagging; the trace stays open on the step. */
  const clear = () => {
    setPicked(null);
    if (step) open(step.answerId, { partId: step.partId });
  };
  return {
    step,
    reason,
    setReason: (next: string | null) =>
      setPicked(
        step && next ? { answerId: step.answerId, partId: step.partId, reason: next } : null,
      ),
    clear,
    /**
     * The message and the flag to send with it, for the turn that diagnoses the
     * step. If it comes back unsent, so do the member's own words, the flag and its reason.
     */
    message: (text: string) => {
      clear();
      return [
        reason ? `${reason}. ${text}` : text,
        step
          ? {
              flag: {
                answerId: step.answerId,
                ...(step.partId ? { partId: step.partId } : {}),
                ...(reason ? { reason } : {}),
              },
              typed: text,
              onReturned: () => {
                open(step.answerId, { partId: step.partId, flagging: true });
                setPicked(picked);
              },
            }
          : {},
      ] as const;
    },
  };
}
