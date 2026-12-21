"use client";
import { useCallback, useId, useMemo, useState, type ReactNode } from "react";

import type { AnswerReadings } from "./answer-reading";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog";
import { ErrorNotice } from "./error-notice";
import { SHARED_WITH_PRODUCT_TEAM } from "./shared-notice";
import { Textarea } from "./textarea";

/** The most a report may say; the server refuses more. */
export const REPORT_PROBLEM_MAX_LENGTH = 1000;

/** Sends one report: the person's own words about one of their answers. */
export type SendReport = (answerId: string, text: string) => Promise<void>;

const errorText = (cause: unknown) =>
  cause instanceof Error && cause.message ? cause.message : "Could not send that.";

/**
 * "Report a problem" in the embedded chat: a small dialog with one
 * required box for what looks wrong, the sentence that says who will see it,
 * and Cancel and Send. Sent, it says so and closes on Done; a failure keeps
 * the words and says why. Open while `answerId` is set.
 */
export function ReportProblemDialog({
  answerId,
  send,
  onClose,
}: {
  readonly answerId: string | null;
  readonly send: SendReport;
  readonly onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"editing" | "sending" | "sent">("editing");
  const [error, setError] = useState<string | null>(null);
  const boxId = useId();
  const close = () => {
    setText("");
    setState("editing");
    setError(null);
    onClose();
  };
  const words = text.trim();
  const submit = () => {
    if (!answerId || !words || state !== "editing") return;
    setState("sending");
    setError(null);
    send(answerId, words).then(
      () => setState("sent"),
      (cause: unknown) => {
        setState("editing");
        setError(errorText(cause));
      },
    );
  };
  return (
    <Dialog open={answerId !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent data-slot="report-problem" className="max-w-md gap-3 p-5">
        <DialogHeader>
          <DialogTitle className="text-lg">Report a problem</DialogTitle>
          {state === "sent" ? null : (
            <DialogDescription className="text-sm">{SHARED_WITH_PRODUCT_TEAM}</DialogDescription>
          )}
        </DialogHeader>
        {state === "sent" ? (
          <>
            <p role="status" className="text-base text-muted-foreground">
              Sent to the team. Thanks for telling us.
            </p>
            <div className="flex justify-end">
              <Button type="button" size="sm" onClick={close}>
                Done
              </Button>
            </div>
          </>
        ) : (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <label htmlFor={boxId} className="text-base font-medium">
              What looks wrong?
            </label>
            <Textarea
              id={boxId}
              value={text}
              required
              maxLength={REPORT_PROBLEM_MAX_LENGTH}
              rows={3}
              placeholder="e.g. Revenue should exclude refunds"
              onChange={(event) => setText(event.target.value)}
            />
            {error ? <ErrorNotice message={error} className="py-1" /> : null}
            <div className="flex justify-end gap-1">
              <Button type="button" variant="ghost" size="sm" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={!words || state === "sending"}>
                {state === "sending" ? "Sending…" : "Send"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The embed's readings host: only `report`, which opens the dialog for
 * that answer. No thumbs, no Explain: the end user has no trace to open. Put
 * `readings` on the answer source and render `dialog` beside the answers; the
 * card's ⋯ menu then offers Report a problem, as in the app.
 */
export function useReportProblem(send: SendReport): {
  readonly readings: AnswerReadings;
  readonly dialog: ReactNode;
} {
  const [answerId, setAnswerId] = useState<string | null>(null);
  const report = useCallback((id: string) => setAnswerId(id), []);
  const readings = useMemo<AnswerReadings>(() => ({ report }), [report]);
  return {
    readings,
    dialog: (
      <ReportProblemDialog answerId={answerId} send={send} onClose={() => setAnswerId(null)} />
    ),
  };
}
