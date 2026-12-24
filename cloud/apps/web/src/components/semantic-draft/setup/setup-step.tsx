"use client";
import { useState } from "react";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import type { StagingStatus } from "@/components/semantic-draft/checks/use-auto-staging";
import { pendingJoins } from "@/components/semantic-draft/checks/join-candidates";
import { NumberChecks } from "@/components/semantic-draft/checks/number-checks";
import { DraftOnboardingIssues } from "../checks/onboarding-issues";
import { CodeSetupReady } from "./code-setup-ready";
import { SetupEnd } from "./setup-ready";
import { WorthKnowing, worthKnowing } from "../checks/worth-knowing";

/** Where first-time setup is: the one card it shows next, in order. */
export type SetupStepKind = "none" | "joins" | "worth-knowing" | "end";

export function setupStepOf(
  model: Pick<DraftWorkingCopy, "state">,
  waiting: boolean,
  /** Findings the member skipped, which aren't asked about again. */
  skipped?: ReadonlySet<string>,
): SetupStepKind {
  const state = model.state!;
  if (waiting || !state.draft.datasets.length) return "none";
  // Joins change which rows a measure counts, so they come before anything about the numbers.
  if (pendingJoins(state).length) return "joins";
  if (worthKnowing(state.numberFindings ?? [], skipped).length) return "worth-knowing";
  return "end";
}

/**
 * First-time setup shows one card at a time below the conversation: suggested
 * joins, then what changes a number (Worth knowing), then where setup ends
 * (unverified measures, then Needs review, then ready, with the optional number
 * checks last). Nothing shows while the assistant is asking or replying.
 */
export function SetupStep({
  model,
  staging,
  code = false,
  waiting,
  onFix,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  /** Assisted code onboarding: setup ends in an export, not a publish. */
  code?: boolean;
  /** The assistant is asking a question or replying. */
  waiting: boolean;
  onFix: (request: string) => Promise<boolean>;
}) {
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const step = setupStepOf(model, waiting, skipped);
  if (step === "joins") return <DraftOnboardingIssues model={model} />;
  if (step === "worth-knowing")
    return (
      <WorthKnowing
        state={model.state!}
        disabled={model.busy || model.readOnly}
        skipped={skipped}
        onSkip={(ids) => setSkipped((current) => new Set([...current, ...ids]))}
      />
    );
  if (step === "end" && code && staging.kind === "ready") return <CodeSetupReady model={model} />;
  if (step === "end")
    return (
      <SetupEnd
        model={model}
        staging={staging}
        reviewable
        // Optional, and only once nothing else is left: a few numbers to confirm.
        afterReady={
          <NumberChecks key={model.state!.deploymentDraftId} model={model} onFix={onFix} />
        }
      />
    );
  return null;
}
