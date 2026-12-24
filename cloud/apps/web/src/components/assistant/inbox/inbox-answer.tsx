"use client";

import { useCallback, useState } from "react";
import { AnswerCard, AnswerSourceProvider, type TurnAnswer } from "@hypequery/embed/internal/ui";
import { productionAnswers } from "@/components/assistant/answer-source";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Skeleton } from "@/components/ui/skeleton";
import { requestJson } from "@/lib/client/fetch";
import { useLoaded } from "@/lib/client/use-loaded";

type SharedAnswer = { readonly question: string | null; readonly answer: TurnAnswer };

const LOAD_FAILED = "Could not load the answer.";

/**
 * "View answer": the one answer an Inbox item is about, read-only, as its
 * card, run again on Production. Only that answer and its question: the rest
 * of the member's chat stays private to them.
 */
export function InboxAnswer({ id, label }: { id: string; label: string }) {
  const [open, setOpen] = useState(false);
  const read = useCallback(
    () =>
      requestJson<SharedAnswer>(
        `/api/assistant/inbox/answer?id=${encodeURIComponent(id)}`,
        {},
        { fallback: LOAD_FAILED },
      ),
    [id],
  );
  const shared = useLoaded(read, { enabled: open, fallback: LOAD_FAILED });
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0 text-sm font-normal"
        aria-label={`View the answer for ${label}`}
        onClick={() => setOpen(true)}
      >
        View answer
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>The answer they saw</DialogTitle>
            <DialogDescription>
              Run again on Production now, so the numbers can differ from what they saw. Only this
              answer is shared; the rest of their chat stays private.
            </DialogDescription>
          </DialogHeader>
          {!shared.data && !shared.error ? <Skeleton className="h-40 w-full" /> : null}
          {shared.error ? (
            <ErrorNotice message={shared.error} onRetry={() => void shared.reload()} />
          ) : null}
          {shared.data ? (
            <div className="space-y-3 text-base">
              {shared.data.question ? (
                <p>
                  <span className="text-muted-foreground">They asked </span>“{shared.data.question}”
                </p>
              ) : null}
              <AnswerSourceProvider source={productionAnswers}>
                <AnswerCard answer={shared.data.answer} />
              </AnswerSourceProvider>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
