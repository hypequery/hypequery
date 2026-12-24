"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { draftErrorMessage, draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import type { PublishState, Item, CopyPatch } from "./workspace-types";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";

/** What `runChecks` resolves when a newer run (or leaving the page) stopped it: not a failure. */
export type ChecksAborted = { readonly aborted: true };

export const checksAborted = (
  result: PublishState | ChecksAborted | null,
): result is ChecksAborted => result !== null && "aborted" in result;

/**
 * Whether a draft read or write that answered should replace the one shown.
 * Responses overlap (saves, rescans, answers, the assistant): within one
 * draft the higher revision wins, and at the same revision (or across
 * drafts) only the latest request issued applies, so an older response never
 * replaces a newer draft.
 */
export function newerDraft(
  current: DraftState | null,
  loaded: DraftState,
  latestIssued: boolean,
): boolean {
  if (current && current.deploymentDraftId === loaded.deploymentDraftId) {
    if (loaded.revision !== current.revision) return loaded.revision > current.revision;
  }
  return latestIssued;
}

export function useDraftWorkingCopy({
  draftId,
  initialState = null,
  onDraftLoaded,
  onDraftCreated,
  enabled = true,
}: {
  draftId: string | null;
  /**
   * The draft as the page loaded it, shown at once instead of loading it
   * again; it counts only for the draft it is (`draftId`). Later loads (a
   * reload, the assistant's changes) fetch as usual.
   */
  initialState?: DraftState | null;
  onDraftLoaded?: (draft: DraftState) => void;
  onDraftCreated: (id: string) => void;
  /** False skips loading, e.g. before ClickHouse is connected. */
  enabled?: boolean;
}) {
  const initial = initialState?.deploymentDraftId === draftId ? initialState : null;
  const [state, setState] = useState<DraftState | null>(initial);
  // The page's draft stands in for the first load, once.
  const loadedByPage = useRef(initial !== null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [publish, setPublish] = useState<PublishState | null>(null);
  const [checking, setChecking] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const [savedRevision, setSaved] = useState<{
    name: string;
    stagingUrl: string;
    identity: string;
    releaseIdentity: string;
  } | null>(null);
  // Several things lock the editor at once (a chat turn, Start from live, a rescan, a
  // Save, a join decision): it stays locked until the last of them ends.
  const [busyHolders, setBusyHolders] = useState(0);
  const busy = busyHolders > 0;
  /** Locks the editor until the returned `end` is called (more calls are ignored). */
  const beginBusy = useCallback(() => {
    setBusyHolders((count) => count + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      setBusyHolders((count) => count - 1);
    };
  }, []);
  // The chat turn still says setBusy(true)/setBusy(false): one holder of its own.
  const legacyHolder = useRef<(() => void) | null>(null);
  const setBusy: Dispatch<SetStateAction<boolean>> = useCallback(
    (value) => {
      const next = typeof value === "function" ? value(legacyHolder.current !== null) : value;
      if (next && !legacyHolder.current) legacyHolder.current = beginBusy();
      else if (!next && legacyHolder.current) {
        legacyHolder.current();
        legacyHolder.current = null;
      }
    },
    [beginBusy],
  );
  const checkRef = useRef<AbortController | null>(null);

  const readOnly = !state || state.managedBy === "code" || state.archived;
  const draftIdentity = state?.draftIdentity ?? null;
  // Requests after the first load name the draft shown.
  const stateDraftId = state?.deploymentDraftId ?? null;

  // Every request that answers with a whole draft (reloads, saves, rescans) takes a
  // number in one sequence; see `newerDraft` for which answer is shown.
  const requests = useRef(0);
  const accept = useCallback((sequence: number, loaded: DraftState) => {
    const latestIssued = sequence === requests.current;
    setState((current) => (newerDraft(current, loaded, latestIssued) ? loaded : current));
    return latestIssued;
  }, []);
  const reload = useCallback(async () => {
    const sequence = ++requests.current;
    try {
      const response = await draftFetch(draftId, "/api/semantic-draft", { cache: "no-store" });
      if (response.ok) {
        // Even superseded, a higher revision of this draft still shows (see `newerDraft`).
        const loaded = (await response.json()) as DraftState;
        if (!accept(sequence, loaded)) return;
        setLoadError(null);
        onDraftLoaded?.(loaded);
        return;
      }
      if (sequence !== requests.current) return;
      setLoadError(await errorOf(response, "Could not load the draft."));
    } catch (error) {
      if (sequence === requests.current)
        setLoadError(draftErrorMessage(error, "Could not load the draft."));
    }
  }, [draftId, onDraftLoaded, accept]);

  useEffect(() => {
    if (!enabled) return;
    // The draft is external state; reload only sets it once the response arrives.
    if (loadedByPage.current) loadedByPage.current = false;
    else void reload();
    return () => {
      checkRef.current?.abort();
    };
  }, [reload, enabled]);

  const saved = savedRevision?.identity === draftIdentity ? savedRevision : null;

  const applyState = useCallback(
    async (sequence: number, response: Response, fallback: string, created = false) => {
      if (!response.ok) {
        setReviewError(await errorOf(response, fallback));
        return;
      }
      setReviewError(null);
      const loaded = (await response.json()) as DraftState;
      // A new draft (Start from live) is the one to follow from now on.
      if (created) setState(loaded);
      else if (!accept(sequence, loaded)) return;
      onDraftLoaded?.(loaded);
      if (created) onDraftCreated(loaded.deploymentDraftId);
    },
    [onDraftLoaded, onDraftCreated, accept],
  );

  const save = async (dataset: string, item: Item, patch: CopyPatch) => {
    const sequence = ++requests.current;
    try {
      const response = await draftFetch(stateDraftId, "/api/semantic-draft", {
        method: "PATCH",
        json: { dataset, kind: item.kind, name: item.name, ...patch },
      });
      if (!response.ok) return await errorOf(response, "Could not save that change.");
      accept(sequence, (await response.json()) as DraftState);
      return null;
    } catch (failure) {
      return draftErrorMessage(failure, "Could not save that change.");
    }
  };

  /** All five gates for the current draft; Save needs a passing run for it. */
  const runChecks = async ({
    fresh = false,
  }: {
    /** Rerun every measure check, even ones stored for this exact model ("Check again"). */
    fresh?: boolean;
  } = {}): Promise<PublishState | ChecksAborted | null> => {
    checkRef.current?.abort();
    const controller = new AbortController();
    checkRef.current = controller;
    setChecking(true);
    setPublish(null);
    setPublishError(null);
    try {
      const response = await draftFetch(
        stateDraftId,
        `/api/semantic-draft/publish${fresh ? "?fresh=1" : ""}`,
        { cache: "no-store", signal: controller.signal },
      );
      if (response.ok) {
        const result = (await response.json()) as PublishState;
        setPublish(result);
        return result;
      }
      // The draft moved on while the checks ran (e.g. the assistant edited it). That isn't
      // an error: take the newer draft, whose own pause runs the checks again.
      if (response.status === 409) {
        await reload();
        return null;
      }
      setPublishError(await errorOf(response, "Could not run the checks.", state?.draft));
    } catch (error) {
      if (controller.signal.aborted) return { aborted: true };
      setPublishError(draftErrorMessage(error, "Could not run the checks."));
    } finally {
      if (checkRef.current === controller) setChecking(false);
    }
    return null;
  };

  /** A POST that answers with the whole draft: Start from live (`created`) or a rescan. */
  const postAction = (action: "start-from-live" | "rescan", fallback: string, created = false) => {
    const end = beginBusy();
    const sequence = ++requests.current;
    void draftFetch(stateDraftId, "/api/semantic-draft", { method: "POST", json: { action } })
      .then((response) => applyState(sequence, response, fallback, created))
      .catch((failure: unknown) => setReviewError(draftErrorMessage(failure, fallback)))
      .finally(end);
  };
  const startFromLive = () => {
    setConfirmLive(false);
    postAction("start-from-live", "Could not load the live data model.", true);
  };
  const rescan = () => postAction("rescan", "Could not rescan the schema.");

  /**
   * Resolves to the saved release's identity, or null when nothing was saved.
   * `quiet` (automatic staging) leaves the editor usable while it runs, and
   * never touches the foreground error: staging reports its own outcome.
   */
  // One save per draft identity at a time: staging and the header's Save can both ask.
  const saving = useRef(new Map<string, Promise<string | null>>());
  const doSave = (
    identity = publish?.draftIdentity,
    options: { quiet?: boolean } = {},
  ): Promise<string | null> => {
    if (!identity) return Promise.resolve(null);
    const inFlight = saving.current.get(identity);
    if (inFlight) return inFlight;
    const run = saveOnce(identity, options).finally(() => saving.current.delete(identity));
    saving.current.set(identity, run);
    return run;
  };
  const saveOnce = async (
    identity: string,
    { quiet = false }: { quiet?: boolean },
  ): Promise<string | null> => {
    const end = quiet ? () => {} : beginBusy();
    if (!quiet) setPublishError(null);
    try {
      const response = await draftFetch(stateDraftId, "/api/semantic-draft/save", {
        method: "POST",
        json: { expectedDraftIdentity: identity },
      });
      if (response.ok) {
        const result = (await response.json()) as {
          name: string;
          stagingUrl: string;
          releaseIdentity: string;
        };
        setSaved({
          name: result.name,
          stagingUrl: result.stagingUrl,
          identity,
          releaseIdentity: result.releaseIdentity,
        });
        // What was staged is the baseline now, unless the draft moved on meanwhile.
        setState((current) =>
          current && current.draftIdentity === identity
            ? { ...current, savedContract: current.draft, everSaved: true }
            : current,
        );
        return result.releaseIdentity;
      } else if (quiet && response.status === 409) {
        // The draft moved on while staging ran; the next pause stages the newer one.
        return null;
      } else {
        const failure = await errorOf(response.clone(), "Could not save the draft.", state?.draft);
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          gates?: GateResult[];
        };
        if (body.gates) {
          const gates = body.gates;
          setPublish((current) => (current ? { ...current, gates, canPublish: false } : current));
        }
        if (!quiet) setPublishError(failure);
      }
    } catch (error) {
      if (!quiet) setPublishError(draftErrorMessage(error, "Could not save the draft."));
    } finally {
      end();
    }
    return null;
  };

  const checked = publish && publish.draftIdentity === draftIdentity ? publish : null;
  return {
    state,
    setState,
    loadError,
    checking,
    busy,
    beginBusy,
    setBusy,
    readOnly,
    reload,
    save,
    runChecks,
    rescan,
    doSave,
    setPublishError,
    startFromLive,
    saved,
    checked,
    confirmLive,
    setConfirmLive,
    reviewError,
    publishError,
  };
}
export type DraftWorkingCopy = ReturnType<typeof useDraftWorkingCopy>;
