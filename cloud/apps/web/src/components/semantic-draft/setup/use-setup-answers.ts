"use client";
import { useEffect, useRef, useState } from "react";
import {
  newerDraft,
  type DraftWorkingCopy,
} from "@/components/semantic-draft/use-draft-working-copy";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import { preselectedTables, setupTables } from "@/lib/semantic-draft/setup/setup";
import { errorMessage } from "@/lib/client/error-message";
import { RequestError } from "@/lib/client/fetch";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

/** Key order independent: answers read back from jsonb come back with their keys reordered. */
export function sameAnswers(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
          )
        : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * Local edits stay recoverable on a failed save. A save refused for a stale
 * revision reads the server's working copy and saves the local answers on top
 * of it once; only a second conflict asks the member (Retry, or Reload to drop
 * the local answers). An error pauses autosave, never an explicit save.
 */
export function useSetupAnswers(model: DraftWorkingCopy) {
  const [local, setLocal] = useState<{ draftId: string; answers: SetupAnswers } | null>(null);
  const edits = local?.draftId === model.state?.deploymentDraftId ? (local?.answers ?? null) : null;
  const setEdits = (answers: SetupAnswers) => {
    if (model.state) setLocal({ draftId: model.state.deploymentDraftId, answers });
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<number | null> | null>(null);
  /** What the last successful save stored, so a save that waited on it knows if it is covered. */
  const stored = useRef<SetupAnswers | null>(null);
  const answers: SetupAnswers = edits ??
    model.state?.setupAnswers ?? {
      description: "",
      // Not asked in setup: it changed no number, only a sentence in the drafting request.
      audiences: [],
      tables: model.state ? preselectedTables(setupTables(model.state.schema)) : [],
      priorityMetrics: "",
      anchor: { metric: "", value: "", period: "", source: "" },
    };
  // Compared by content: a string comparison of reordered keys re-saved every 500 ms forever.
  const dirty = edits !== null && !sameAnswers(edits, model.state?.setupAnswers);

  /** The server's working copy; local answers are kept, so they apply on top of it. */
  const readServer = async (draftId: string) => {
    const fresh = await draftJson<DraftState>("/api/semantic-draft", {
      draftId,
      fallback: "Could not reload saved context. Your local answers are kept.",
    });
    // Never replaces a newer revision another response already applied.
    model.setState((current) => (newerDraft(current, fresh, true) ? fresh : current));
    return fresh;
  };

  const persist = async (
    snapshot: SetupAnswers,
    deploymentDraftId: string,
    revision: number,
    retried = false,
  ): Promise<number> => {
    let body: { revision: number; answers: SetupAnswers };
    try {
      body = await draftJson("/api/semantic-draft/setup", {
        draftId: deploymentDraftId,
        method: "PATCH",
        json: { revision, answers: snapshot },
        fallback: "Could not save setup context.",
      });
    } catch (failure) {
      const stale = failure instanceof RequestError && failure.status === 409;
      if (stale && !retried) {
        // Saved elsewhere since this read: take the newer revision, then save these answers on top.
        const fresh = await readServer(deploymentDraftId).catch(() => null);
        if (fresh?.deploymentDraftId === deploymentDraftId)
          return persist(snapshot, deploymentDraftId, fresh.revision, true);
      }
      setConflict(stale);
      throw failure;
    }
    stored.current = body.answers;
    model.setState((current) =>
      current && current.deploymentDraftId === deploymentDraftId
        ? { ...current, revision: body.revision, setupAnswers: body.answers }
        : current,
    );
    setError(null);
    setConflict(false);
    return body.revision;
  };

  /**
   * Resolves the draft revision that holds the answers, for a request that follows at once
   * (before the new state renders), or null when they aren't saved.
   */
  const save = async (override?: SetupAnswers): Promise<number | null> => {
    if (timer.current) clearTimeout(timer.current);
    const snapshot = override ?? answers;
    // Kept even when it can't be saved now: autosave saves it next.
    if (override) setEdits(override);
    if (inFlight.current) {
      const saved = await inFlight.current;
      return sameAnswers(snapshot, stored.current) ? saved : null;
    }
    if (!model.state || model.busy) return null;
    if (sameAnswers(snapshot, model.state.setupAnswers)) return model.state.revision;
    const { revision, deploymentDraftId } = model.state;
    setSaving(true);
    const attempt = persist(snapshot, deploymentDraftId, revision).catch((failure: unknown) => {
      setError(errorMessage(failure));
      return null;
    });
    inFlight.current = attempt;
    try {
      return await attempt;
    } finally {
      inFlight.current = null;
      setSaving(false);
    }
  };
  useEffect(() => {
    if (!dirty || model.busy || saving || error) return;
    timer.current = setTimeout(() => {
      void save();
    }, 500);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // The save snapshot changes with the form or server revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers, dirty, model.state?.revision, model.busy, saving, error]);
  /** Drops the local answers for what the server has. */
  const reload = async () => {
    if (!model.state) return;
    try {
      await readServer(model.state.deploymentDraftId);
      setLocal(null);
      setError(null);
      setConflict(false);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };
  return {
    answers,
    setAnswers: setEdits,
    saving,
    dirty,
    error,
    conflict,
    save,
    reload,
    /** Saves the local answers again now. */
    retry: () => {
      setError(null);
      setConflict(false);
      void save();
    },
  };
}
