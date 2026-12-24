"use client";

import { useId } from "react";
import { toast } from "sonner";
import { SHARED_WITH_TEAM } from "@/components/assistant/inbox/shared-notice";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  CAUSE_LABELS,
  DRAFT_CAUSES,
  fixField,
  fixTargetLine,
  type Diagnosis,
  type Fix,
} from "@/lib/chat-record/fix";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { DraftPicker, useDraftChoice } from "./correction-draft";
import { FixDiff, FixPreview } from "./fix-preview";
import { sendCorrection } from "./fix-requests";
import { useSaveFix } from "./use-save-fix";

type Cause = Diagnosis["causes"][number];

/** What the tray offers first, by who is asking and why (product plan, "Directing a fix"). */
export type FixAction = "open-draft" | "re-answer" | "send-to-team";

export function primaryAction(cause: Cause, editor: boolean): FixAction {
  const fix = cause.fix;
  if (DRAFT_CAUSES.has(cause.cause) && fix && fix.target !== "none")
    return editor ? "open-draft" : "send-to-team";
  return "re-answer";
}

const ACTION_LABELS: Record<FixAction, string> = {
  "open-draft": "Save to draft",
  "re-answer": "Re-answer",
  "send-to-team": "Send to the team",
};

/** What Re-answer asks: the fix's reading spelled out, or its guidance. */
export function reanswerText(fix: Fix | undefined, phrase: string | undefined) {
  const field = fix ? fixField(fix) : null;
  if (field)
    return `Answer my last question again, reading ${phrase ? `"${phrase}"` : "it"} as ${field.dataset}.${field.field}.`;
  if (fix?.target === "none" && fix.guidance) return fix.guidance;
  return "Answer my last question again, with only what I asked for in it.";
}

/**
 * The fix tray, pinned under the trace: the cause in a line and where
 * the fix goes, the change as a diff, the number before and after (run on
 * Production with the fix's reading), and one primary action for this member
 * and cause. Nothing changes until someone acts.
 */
export function FixTray({
  answerId,
  partId,
  phrase,
  cause,
  editor,
  onReanswer,
  onDone,
}: {
  answerId: string;
  partId?: string | undefined;
  /** The question's words at fault, for Re-answer. */
  phrase?: string | undefined;
  cause: Cause;
  editor: boolean;
  /** Sends a normal turn in this chat. */
  onReanswer: (text: string, displayText: string) => void;
  /** An action landed: e.g. re-read the trace. */
  onDone?: () => void;
}) {
  const id = useId();
  const draft = useDraftChoice();
  const saveFix = useSaveFix({ answerId, partId, onUndone: () => onDone?.() });
  const { run, running, isRunning, error } = useAsyncAction({ fallback: "That didn't work." });
  const fix = cause.fix;
  const primary = primaryAction(cause, editor);
  const act = async (action: FixAction) => {
    if (action === "re-answer") {
      onReanswer(reanswerText(fix, phrase), "Re-answer with the fix");
    } else if (action === "send-to-team") {
      await sendCorrection({
        answerId,
        partId,
        note: `${CAUSE_LABELS[cause.cause]}: ${cause.evidence}`.slice(0, 1_000),
        fix,
      });
      toast.success("Sent to your team", { description: "With the trace attached." });
    } else if (fix) {
      await saveFix({ draft, fix, cause: cause.cause });
    }
    onDone?.();
  };
  const start = (action: FixAction) => void run(() => act(action), { key: action });
  return (
    <section aria-label="Fix" data-slot="fix-tray" className="flex flex-col gap-2 p-4 text-base">
      <div className="flex items-center gap-2">
        <b className="font-medium">{fix ? fixTargetLine(fix) : CAUSE_LABELS[cause.cause]}</b>
        <span className="rounded bg-accent-soft px-1.5 py-0.5 text-xs text-accent">
          {CAUSE_LABELS[cause.cause]}
        </span>
      </div>
      <p className="text-muted-foreground">{cause.evidence}</p>
      {fix ? <FixDiff fix={fix} /> : null}
      {primary === "open-draft" ? <DraftPicker id={id} state={draft} /> : null}
      {/* Sending it shares this one question and answer with the team's Inbox (decision 0014). */}
      {primary === "send-to-team" ? (
        <p className="text-xs text-muted-foreground">{SHARED_WITH_TEAM}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {fix ? <FixPreview answerId={answerId} partId={partId} fix={fix} /> : null}
        <span className="ml-auto flex gap-2">
          {primary !== "re-answer" ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={running}
              onClick={() => start("re-answer")}
            >
              Re-answer only
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            loading={isRunning(primary)}
            disabled={running}
            onClick={() => start(primary)}
          >
            {ACTION_LABELS[primary]}
          </Button>
        </span>
      </div>
      {error ? <ErrorNotice message={error} /> : null}
    </section>
  );
}
