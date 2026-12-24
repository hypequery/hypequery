"use client";
import type { TurnChanges } from "@/lib/assistant/threads";
import { changeSetOf } from "@/lib/semantic-draft/review/change-set";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { Contract, ChangeSetFrame } from "./change-set-parts";

export { compileErrorMessages, compileErrors } from "./change-set-parts";
import { PendingChangeSet } from "./pending-change-set";
import { AppliedChangeSet } from "./applied-change-set";

/**
 * One turn's change set (design "Change set · orders"): a proposal waiting
 * for approval, the changes in the draft with undo, or a rejected set.
 */
export function ChangeSetCard({
  changes,
  model,
  deciding = false,
  onDecide,
  failed,
}: {
  changes: TurnChanges;
  model: DraftWorkingCopy;
  deciding?: boolean;
  onDecide?: (decision: {
    action: "apply" | "reject";
    reject?: readonly string[];
    after?: Contract;
  }) => Promise<boolean>;
  /** A failed auto-apply turn whose changes stayed in the draft. */
  failed?: boolean;
}) {
  if (!model.state) return null;
  if (changes.status === "pending" && onDecide)
    return (
      <PendingChangeSet changes={changes} model={model} deciding={deciding} onDecide={onDecide} />
    );
  if (changes.status === "rejected") {
    const rows = changeSetOf(changes.before, changes.after).rows;
    return (
      <ChangeSetFrame
        rows={rows}
        muted
        status={
          <span className="text-muted-foreground">
            Rejected · {rows.length} change{rows.length === 1 ? "" : "s"}
          </span>
        }
      />
    );
  }
  return (
    <AppliedChangeSet
      before={changes.before}
      after={changes.after}
      undoTo={changes.undoTo}
      rejected={changes.rejected}
      auto={changes.auto}
      failed={failed}
      model={model}
    />
  );
}
