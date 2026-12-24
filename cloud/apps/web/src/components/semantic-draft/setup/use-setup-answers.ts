"use client";
import { useEffect, useRef, useState } from "react";
import {
  newerDraft,
  type DraftWorkingCopy,
} from "@/components/semantic-draft/use-draft-working-copy";
import type { SetupAnswers } from "@/lib/semantic-draft/setup/setup-answers";
import { preselectedTables, setupTables } from "@/lib/semantic-draft/setup/setup";
import { draftFetch } from "@/lib/semantic-draft/client/fetch";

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
  const inFlight = useRef<Promise<boolean> | null>(null);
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
    const response = await draftFetch(draftId, "/api/semantic-draft", { cache: "no-store" });
    if (!response.ok)
      throw new Error("Could not reload saved context. Your local answers are kept.");
    const fresh = (await response.json()) as NonNullable<DraftWorkingCopy["state"]>;
    // Never replaces a newer revision another response already applied.
    model.setState((current) => (newerDraft(current, fresh, true) ? fresh : current));
    return fresh;
  };

  const persist = async (
    snapshot: SetupAnswers,
    deploymentDraftId: string,
    revision: number,
    retried = false,
  ): Promise<boolean> => {
    const response = await draftFetch(deploymentDraftId, "/api/semantic-draft/setup", {
      method: "PATCH",
      json: { revision, answers: snapshot },
    });
    const body = (await response.json().catch(() => ({}))) as {
      revision: number;
      answers: SetupAnswers;
      error?: string;
    };
    if (response.status === 409 && !retried) {
      // Saved elsewhere since this read: take the newer revision and save these answers on top.
      const fresh = await readServer(deploymentDraftId).catch(() => null);
      if (fresh?.deploymentDraftId === deploymentDraftId)
        return persist(snapshot, deploymentDraftId, fresh.revision, true);
    }
    if (!response.ok) {
      setConflict(response.status === 409);
      throw new Error(body.error ?? "Could not save setup context.");
    }
    stored.current = body.answers;
    model.setState((current) =>
      current && current.deploymentDraftId === deploymentDraftId
        ? { ...current, revision: body.revision, setupAnswers: body.answers }
        : current,
    );
    setError(null);
    setConflict(false);
    return true;
  };

  const save = async (override?: SetupAnswers): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    const snapshot = override ?? answers;
    // Kept even when it can't be saved now: autosave saves it next.
    if (override) setEdits(override);
    if (inFlight.current) {
      const saved = await inFlight.current;
      return saved && sameAnswers(snapshot, stored.current);
    }
    if (!model.state || model.busy) return false;
    if (sameAnswers(snapshot, model.state.setupAnswers)) return true;
    const { revision, deploymentDraftId } = model.state;
    setSaving(true);
    const attempt = persist(snapshot, deploymentDraftId, revision).catch((failure: unknown) => {
      setError(failure instanceof Error ? failure.message : "Could not save setup context.");
      return false;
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
      setError(failure instanceof Error ? failure.message : "Could not reload saved context.");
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
