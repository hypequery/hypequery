"use client";

import { sendToChat } from "@/lib/semantic-draft/client/chat-events";
import { useTraceDraft } from "./trace-draft-context";
import { SHARED_WITH_TEAM } from "@/components/assistant/inbox/shared-notice";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { storeChatHandoff } from "@/components/semantic-draft/chat/chat-handoff";
import {
  CAUSE_LABELS,
  DRAFT_CAUSES,
  fixDiff,
  fixField,
  fixTargetLine,
  type Diagnosis,
  type Fix,
} from "@/lib/chat-record/fix";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import { cn } from "@/lib/utils";
import {
  DraftPicker,
  draftHrefFor,
  resolveDraft,
  toastSaved,
  undoFix,
  useDraftChoice,
} from "./correction-draft";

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

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2, notation: "compact" });

type Preview = { before: number | null; after: number | null } | null;

async function post(path: string, body: unknown) {
  const response = await draftFetch(null, path, { method: "POST", json: body });
  if (!response.ok) throw new Error(await errorOf(response, "That didn't work. Try again."));
  return response.json();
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
  const router = useRouter();
  const inDraft = useTraceDraft();
  const openIn = (draftId: string, href: string) =>
    inDraft && inDraft.draftId === draftId ? inDraft.onOpen() : router.push(href);
  const id = useId();
  const draft = useDraftChoice();
  const [preview, setPreview] = useState<{ of: string; value: Preview } | null>(null);
  const [busy, setBusy] = useState<FixAction | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const fix = cause.fix;
  const key = JSON.stringify([answerId, partId, fix]);
  useEffect(() => {
    if (!fix || !fixField(fix)) return;
    let live = true;
    post("/api/assistant/fixes/preview", {
      answerId,
      ...(partId ? { partId } : {}),
      fix,
    }).then(
      (body: { preview?: Preview }) => {
        if (live) setPreview({ of: key, value: body.preview ?? null });
      },
      () => {
        if (live) setPreview({ of: key, value: null });
      },
    );
    return () => {
      live = false;
    };
  }, [answerId, partId, fix, key]);
  const shown = preview?.of === key ? preview.value : undefined;
  const primary = primaryAction(cause, editor);
  const run = async (action: FixAction) => {
    setBusy(action);
    setNotice(null);
    try {
      if (action === "re-answer") {
        onReanswer(reanswerText(fix, phrase), "Re-answer with the fix");
      } else if (action === "send-to-team") {
        await post("/api/assistant/corrections", {
          answerId,
          ...(partId ? { partId } : {}),
          note: `${CAUSE_LABELS[cause.cause]}: ${cause.evidence}`.slice(0, 1_000),
          ...(fix ? { fix } : {}),
        });
        toast.success("Sent to your team", { description: "With the trace attached." });
      } else if (action === "open-draft" && fix) {
        const chosen = await resolveDraft(draft);
        if (typeof chosen === "string") {
          setNotice({ ok: false, text: chosen });
          return;
        }
        const saved = (await post("/api/assistant/fixes", {
          answerId,
          ...(partId ? { partId } : {}),
          fix,
          cause: cause.cause,
          draftId: chosen.draftId,
        })) as { draftId: string; draftName: string; revision: number; request?: string };
        window.dispatchEvent(new Event("hypequery:drafts-refresh"));
        if (inDraft && inDraft.draftId === saved.draftId) inDraft.onChanged();
        const chatHref = `/chat?draft=${encodeURIComponent(saved.draftId)}`;
        if (saved.request && inDraft && inDraft.draftId === saved.draftId) {
          // Already here: the draft's own assistant builds it now.
          sendToChat({ message: saved.request });
          toast.success(`Asked this draft's assistant in ${saved.draftName}`);
        } else if (saved.request) {
          storeChatHandoff({ draftId: saved.draftId, message: saved.request, started: true });
          toast.success(`Ready in draft ${saved.draftName}`, {
            description: "Open the draft and its assistant builds it.",
            action: { label: "Open draft", onClick: () => router.push(chatHref) },
          });
        } else
          toastSaved({
            draftName: saved.draftName,
            fix,
            open: () => openIn(saved.draftId, draftHrefFor(saved.draftId, fix)),
            undo: async () => {
              const failed = await undoFix({
                answerId,
                draftId: saved.draftId,
                revision: saved.revision,
              });
              if (failed) toast.error("Couldn't undo it", { description: failed });
              else {
                toast.success(`Taken back out of ${saved.draftName}`);
                if (inDraft && inDraft.draftId === saved.draftId) inDraft.onChanged();
                onDone?.();
              }
            },
          });
      }
      onDone?.();
    } catch (failure) {
      setNotice({
        ok: false,
        text: failure instanceof Error ? failure.message : "That didn't work.",
      });
    } finally {
      setBusy(null);
    }
  };
  const diff = fix ? fixDiff(fix) : null;
  return (
    <section aria-label="Fix" data-slot="fix-tray" className="flex flex-col gap-2 p-4 text-base">
      <div className="flex items-center gap-2">
        <b className="font-medium">{fix ? fixTargetLine(fix) : CAUSE_LABELS[cause.cause]}</b>
        <span className="rounded bg-accent-soft px-1.5 py-0.5 text-xs text-accent">
          {CAUSE_LABELS[cause.cause]}
        </span>
      </div>
      <p className="text-muted-foreground">{cause.evidence}</p>
      {diff && diff.lines.length ? (
        <div className="rounded-md border border-border bg-bg-alt font-mono text-sm">
          <div className="border-b border-border px-2.5 py-1 text-muted-foreground">
            {diff.context}
          </div>
          {diff.lines.map((line) => (
            <div
              key={line}
              className={cn("px-2.5 py-1", line.startsWith("+") && "bg-success-soft text-success")}
            >
              {line}
            </div>
          ))}
        </div>
      ) : null}
      {primary === "open-draft" ? <DraftPicker id={id} state={draft} /> : null}
      {/* Sending it shares this one question and answer with the team's Inbox (decision 0014). */}
      {primary === "send-to-team" ? (
        <p className="text-xs text-muted-foreground">{SHARED_WITH_TEAM}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {fix && fixField(fix) ? (
          <span data-slot="fix-preview" className="text-muted-foreground">
            Preview on Production{" "}
            {shown === undefined ? (
              "…"
            ) : shown && shown.before !== null && shown.after !== null ? (
              <>
                <span className="line-through">{number.format(shown.before)}</span> →{" "}
                <b className="text-foreground">{number.format(shown.after)}</b>
              </>
            ) : (
              "not available"
            )}
          </span>
        ) : null}
        <span className="ml-auto flex gap-2">
          {primary !== "re-answer" ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={() => void run("re-answer")}
            >
              Re-answer only
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            loading={busy === primary}
            disabled={busy !== null}
            onClick={() => void run(primary)}
          >
            {ACTION_LABELS[primary]}
          </Button>
        </span>
      </div>
      {notice ? (
        notice.ok ? (
          <p role="status" className="text-success">
            {notice.text}
          </p>
        ) : (
          <ErrorNotice message={notice.text} />
        )
      ) : null}
    </section>
  );
}
