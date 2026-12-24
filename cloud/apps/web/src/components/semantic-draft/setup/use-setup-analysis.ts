"use client";
import { useEffect, useRef, useState } from "react";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { isActiveRun, type CellStatus, type RunStatus } from "@/lib/semantic-draft/runs/status";
import { RequestError } from "@/lib/client/fetch";
import { usePoll } from "@/lib/client/use-poll";
import { draftJson } from "@/lib/semantic-draft/client/fetch";

const POLL_MS = 1_500;
/** A run works in bounded batches; setup resumes it this many times before asking. */
const MAX_AUTO_RESUMES = 20;
/** Refused resumes in a row (409: the draft, run or connection moved) before asking. */
const MAX_REFUSED_RESUMES = 3;

export type RunCell = {
  id: string;
  check: "grain" | "semantics" | "measures" | "joins" | "history" | "anchor";
  table?: string;
  status: CellStatus;
};
export type Run = {
  id: string;
  status: RunStatus;
  /** A finished check's evidence is gone (the schema was re-read): the analysis runs again. */
  stale?: boolean;
  reason?: string;
  retryAfter?: string;
  cells: RunCell[];
};

/**
 * Starts the onboarding run for the chosen tables and follows it to
 * completion, resuming each bounded batch. Progress is the persisted run.
 * A failed poll is retried with backoff before it shows; a run that is
 * cancelled, or that stopped resuming on its own, is `halted` and waits for
 * the member to resume it.
 */
export function useAnalysis(model: DraftWorkingCopy) {
  const draftId = model.state?.deploymentDraftId;
  const endpoint = draftId
    ? `/api/semantic-draft/runs?${new URLSearchParams({ draft: draftId })}`
    : null;
  const [run, setRun] = useState<Run | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Auto-resume gave up; a member resumes. */
  const [exhausted, setExhausted] = useState(false);
  /** The completed run whose results the draft state has been reloaded with. */
  const [reloadedRun, setReloadedRun] = useState<string | null>(null);
  const resumes = useRef(0);
  const refused = useRef(0);
  /** The draft revision the last poll read, which a resume must name. */
  const revision = useRef<number | null>(null);
  const reloaded = useRef<string | null>(null);
  // Reloading the draft must not restart polling.
  const reload = useRef(model.reload);
  useEffect(() => {
    reload.current = model.reload;
  });

  /** False when the server refused it; throws when it couldn't be asked. */
  const resumeRun = async (current: Run, signal?: AbortSignal) => {
    if (!endpoint) return false;
    try {
      const { run: resumed } = await draftJson<{ run: Run }>(endpoint, {
        json: { action: "resume", revision: revision.current, runId: current.id },
        signal,
        fallback: "Could not resume the analysis.",
      });
      setRun(resumed);
      return true;
    } catch (failure) {
      if (failure instanceof RequestError && failure.status !== 0) return false;
      throw failure;
    }
  };

  const { error: pollError, refresh } = usePoll(
    endpoint,
    async (signal) => {
      const body = await draftJson<{ run: Run | null; revision: number }>(endpoint!, {
        signal,
        fallback: "Could not follow the analysis.",
      });
      revision.current = body.revision;
      setRun(body.run);
      setLoaded(true);
      const current = body.run;
      // Nothing moves on its own: no run, a stale one, or a cancelled one.
      if (!current || current.stale) return null;
      if (current.status === "completed") {
        if (reloaded.current !== current.id) {
          await reload.current();
          reloaded.current = current.id;
        }
        setReloadedRun(current.id);
        return null;
      }
      if (current.status === "paused") {
        if (resumes.current >= MAX_AUTO_RESUMES) {
          setExhausted(true);
          return null;
        }
        const wait = current.retryAfter ? Date.parse(current.retryAfter) - Date.now() : 0;
        if (wait > 0) return wait;
        resumes.current++;
        if (await resumeRun(current, signal)) {
          refused.current = 0;
          return POLL_MS;
        }
        // Refused: back off, then read the run again before another try.
        refused.current++;
        if (refused.current >= MAX_REFUSED_RESUMES) {
          setExhausted(true);
          return null;
        }
        return Math.min(30_000, POLL_MS * 2 ** refused.current);
      }
      return isActiveRun(current.status) ? POLL_MS : null;
    },
    { errorMessage: "Could not follow the analysis." },
  );

  const followAgain = () => {
    resumes.current = 0;
    refused.current = 0;
    setExhausted(false);
    setActionError(null);
  };

  /** Starts it from the draft's `revision`; throws with why it couldn't be. */
  const start = async (revision: number) => {
    if (!endpoint) return;
    followAgain();
    const { run: begun } = await draftJson<{ run: Run }>(endpoint, {
      json: { action: "start", revision },
      fallback: "Could not start the analysis.",
    });
    setRun(begun);
    refresh();
  };

  /** Resumes a cancelled run, or one that stopped resuming on its own; finished checks are kept. */
  const resume = async () => {
    if (!run) return false;
    followAgain();
    const resumed = await resumeRun(run).catch(() => false);
    if (!resumed) setActionError("Could not resume the analysis. Try again, or start it again.");
    refresh();
    return resumed;
  };

  const stale = Boolean(run?.stale);
  /** Completed, and the draft state already holds its findings and join checks. */
  const ready = run?.status === "completed" && !stale && reloadedRun === run.id;
  /** Stopped short of done, and nothing will move it on without the member. */
  const halted = !stale && (run?.status === "cancelled" || (run?.status === "paused" && exhausted));
  return {
    run,
    // A load that keeps failing still ends the loading state, so its error and retry show.
    loaded: loaded || Boolean(pollError),
    error: actionError ?? pollError,
    start,
    resume,
    /** Follows the run again after a failed poll. */
    retry: () => {
      setActionError(null);
      refresh();
    },
    ready,
    halted,
    stale,
  };
}
