"use client";
import { useEffect, useRef, useState } from "react";
import { changeCount } from "@/lib/semantic-draft/review/change-set";
import { plainHeldReason, type HeldMeasure } from "@/lib/semantic-draft/checks/held-reasons";
import { checksAborted, type DraftWorkingCopy } from "../use-draft-working-copy";
import type { PublishState } from "../workspace-types";

/** Why measures couldn't be verified, as a sentence: one brief cause, or a pointer to the list. */
export function unverifiedReason(reasons: readonly string[]): string {
  const plain = [...new Set(reasons.map(plainHeldReason))];
  if (plain.length === 1) return plain[0]!.replace(/\.?$/, ".");
  return plain.length
    ? "These couldn't be checked automatically. Reasons are listed with each."
    : "These couldn't be checked automatically.";
}

/** How long to wait before checking again when ClickHouse couldn't be reached. */
export const UNREACHABLE_RETRY_MS = 30_000;

/** How long the saved draft must stay unchanged before staging runs. */
export const AUTO_STAGING_DELAY_MS = 4_000;

export type StagingStatus =
  /** Nothing to stage: a new draft with no changes yet, or read-only. */
  | { readonly kind: "idle" }
  /** The saved draft is the staging release. */
  | { readonly kind: "ready" }
  /** Saved changes wait for a pause in editing. */
  | { readonly kind: "waiting" }
  | { readonly kind: "preparing" }
  /** ClickHouse couldn't be reached; staging tries again shortly. */
  | { readonly kind: "unreachable" }
  /** Checks fail, so staging keeps the previous release until they pass. */
  | { readonly kind: "failing"; readonly count: number }
  /**
   * Checks pass, but the app couldn't verify some measures (e.g. customer-scoped
   * totals): a warning with its reason, cleared by accepting them as unverified.
   */
  | {
      readonly kind: "unverified";
      readonly count: number;
      readonly reason: string;
      readonly confirmable: boolean;
      readonly measures: readonly HeldMeasure[];
    }
  /** Checks passed but the release couldn't be saved; the next change tries again. */
  | { readonly kind: "error" };

type HeldWithConfirmable = HeldMeasure & { readonly confirmable: boolean };

type Attempt = {
  readonly identity: string;
  readonly failing: number;
  readonly error?: boolean;
  readonly unreachable?: boolean;
  /** What the run held, until the saved draft says (stored checks that still stand). */
  readonly held?: readonly HeldWithConfirmable[];
  /** How many confirmations the draft had when it ran: new ones may clear what it held. */
  readonly confirmations?: number;
};

/**
 * What a check run means for staging, or null when every check passed and
 * the draft can be saved as the staging release.
 */
function attemptOf(checked: PublishState, identity: string): Attempt | null {
  const failed = checked.gates.filter((gate) => !gate.ok);
  const failing = failed.length;
  if (failing && failed.every((gate) => gate.unreachable))
    return { identity, failing, unreachable: true };
  if (checked.canPublish) return null;
  const held = checked.heldMeasures ?? [];
  // Measures held only because ClickHouse dropped the connection retry like an unreachable gate.
  if (!failing && held.length && held.every((item) => item.reasons.every(droppedConnection)))
    return { identity, failing: 0, unreachable: true };
  return {
    identity,
    failing,
    error: failing === 0 && !held.length,
    ...(failing === 0 && held.length
      ? {
          held: held.map(({ dataset, measure, reasons, confirmable }) => ({
            dataset,
            measure,
            reasons,
            confirmable: Boolean(confirmable),
          })),
        }
      : {}),
  };
}

const droppedConnection = (reason: string) => /could not be reached/.test(reason);

/**
 * Prepares staging after saves (decision 0014 §3, amended 2026-10-19): once
 * the saved draft differs from its staging release, passes the static checks
 * and has stayed unchanged for a short pause, it runs every check (test
 * queries against ClickHouse) and saves a staging release, without locking the
 * editor. A draft whose checks fail is not retried until it changes again.
 */
export function useAutoStaging(model: DraftWorkingCopy): StagingStatus {
  const state = model.state;
  const identity = state?.draftIdentity ?? null;
  const pending = Boolean(
    state && (state.savedContract ? changeCount(state.savedContract, state.draft) > 0 : true),
  );
  const staticFailing = state ? state.gates.filter((gate) => !gate.ok).length : 0;
  const confirmationCount = state?.schema.measureConfirmations?.length ?? 0;
  const [running, setRunning] = useState<string | null>(null);
  // The last draft identity staging ran for: how many checks failed on it, or
  // that it couldn't be saved.
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const latest = useRef(model);
  useEffect(() => {
    latest.current = model;
  });

  const eligible = Boolean(
    state &&
    identity &&
    !model.readOnly &&
    pending &&
    !staticFailing &&
    state.draft.datasets.length > 0 &&
    (attempt?.identity !== identity ||
      // Confirmed since (e.g. from the chat) and nothing is held now: stage it.
      (attempt.held !== undefined &&
        state.heldMeasures?.length === 0 &&
        attempt.confirmations !== confirmationCount)) &&
    // During setup, stored checks that already hold measures stop staging: the card shows
    // them without running anything. Once published, unverified measures hold nothing back.
    (Boolean(state.liveContract) || !state.heldMeasures?.length),
  );
  const blocked = model.busy || model.checking;
  // A connection blip isn't the draft's fault: try again after a short wait.
  const unreachable = attempt?.identity === identity && attempt.unreachable;
  useEffect(() => {
    if (!unreachable) return;
    const timer = window.setTimeout(() => setAttempt(null), UNREACHABLE_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [unreachable]);

  useEffect(() => {
    if (!eligible || blocked || !identity) return;
    const timer = window.setTimeout(async () => {
      const current = latest.current;
      setRunning(identity);
      try {
        const checked = await current.runChecks();
        // A newer run stopped this one (e.g. "Check again"): its results count instead.
        if (checksAborted(checked)) return;
        // The run failed (the draft didn't move on): ClickHouse is likely down; retry shortly
        // rather than leave staging "preparing" until the next edit.
        if (!checked) {
          if (latest.current.state?.draftIdentity === identity)
            setAttempt({ identity, failing: 0, unreachable: true });
          return;
        }
        // The draft moved on: the newer one gets its own pause.
        if (checked.draftIdentity !== identity) return;
        const outcome = attemptOf(checked, identity);
        if (outcome) {
          setAttempt({
            ...outcome,
            confirmations: latest.current.state?.schema.measureConfirmations?.length ?? 0,
          });
          return;
        }
        // Not retried in a loop: every attempt runs test queries on ClickHouse.
        const saved =
          current.state?.onboardingDeployment === "code"
            ? identity
            : await current.doSave(identity, { quiet: true });
        setAttempt({ identity, failing: 0, error: saved === null });
      } finally {
        setRunning((value) => (value === identity ? null : value));
      }
    }, AUTO_STAGING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [eligible, blocked, identity]);

  // A run started elsewhere ("Check again", Fix with AI) counts like staging's own:
  // the status follows the latest results, and a passing run saves the release.
  const checked = model.checked;
  const ownRun = running === identity;
  useEffect(() => {
    if (!checked || !identity || ownRun || checked.draftIdentity !== identity) return;
    const outcome = attemptOf(checked, identity);
    if (outcome) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a finished check run is external
      setAttempt(outcome);
      return;
    }
    let active = true;
    setRunning(identity);
    void latest.current
      .doSave(identity, { quiet: true })
      .then((saved) => {
        if (active) setAttempt({ identity, failing: 0, error: saved === null });
      })
      .finally(() => setRunning((value) => (value === identity ? null : value)));
    return () => {
      active = false;
    };
    // Only a new result counts; `ownRun` ending must not replay the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checked]);

  if (!state || model.readOnly) return { kind: "idle" };
  if (!pending) return state.everSaved ? { kind: "ready" } : { kind: "idle" };
  if (running === identity) return { kind: "preparing" };
  if (staticFailing) return { kind: "failing", count: staticFailing };
  if (unreachable) return { kind: "unreachable" };
  if (attempt?.identity === identity && attempt.failing)
    return { kind: "failing", count: attempt.failing };
  // The saved draft is the authority (it includes accepted measures); the last run fills in
  // only when its checks can't be reused, e.g. a run that stopped short.
  const held =
    state.heldMeasures ?? (attempt?.identity === identity ? attempt.held : undefined) ?? [];
  if (held.length)
    return {
      kind: "unverified",
      count: held.length,
      reason: unverifiedReason(held.flatMap((item) => item.reasons)),
      confirmable: held.every((item) => item.confirmable),
      measures: held.map(({ dataset, measure, reasons }) => ({ dataset, measure, reasons })),
    };
  if (attempt?.identity === identity && attempt.error) return { kind: "error" };
  if (state.onboardingDeployment === "code" && attempt?.identity === identity)
    return { kind: "ready" };
  return { kind: "waiting" };
}
