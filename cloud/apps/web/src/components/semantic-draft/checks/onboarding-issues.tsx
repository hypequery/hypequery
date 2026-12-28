"use client";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { JoinDecision, pendingJoins } from "@/components/semantic-draft/checks/join-candidates";

/**
 * Decisions before publishing, one at a time. Status columns are dimensions and
 * Core gaps are "not included yet", so what's left to decide here is each
 * suggested join; measure definitions are asked by the assistant in the chat.
 */
export function DraftOnboardingIssues({ model }: { model: DraftWorkingCopy }) {
  const state = model.state!;
  const joins = pendingJoins(state);
  return joins[0] ? (
    <JoinDecision
      key={joins[0].id}
      model={model}
      candidate={joins[0]}
      index={0}
      total={joins.length}
    />
  ) : null;
}
