"use client";

import { useEffect, useState } from "react";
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
import { errorOf } from "@/lib/semantic-draft/client/fetch";

type Loaded =
  { readonly question: string | null; readonly answer: TurnAnswer } | { readonly error: string };

/**
 * "View answer": the one answer an Inbox item is about, read-only, as its
 * card, run again on Production. Only that answer and its question: the rest
 * of the member's chat stays private to them.
 */
export function InboxAnswer({ id, label }: { id: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!open || loaded) return;
    const controller = new AbortController();
    fetch(`/api/assistant/inbox/answer?id=${encodeURIComponent(id)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) =>
        response.ok
          ? ((await response.json()) as Loaded)
          : { error: await errorOf(response, "Could not load the answer.") },
      )
      .then(setLoaded, () => {
        if (!controller.signal.aborted) setLoaded({ error: "Could not load the answer." });
      });
    return () => controller.abort();
  }, [open, loaded, id]);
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
          {loaded === null ? <Skeleton className="h-40 w-full" /> : null}
          {loaded && "error" in loaded ? <ErrorNotice message={loaded.error} /> : null}
          {loaded && "answer" in loaded ? (
            <div className="space-y-3 text-base">
              {loaded.question ? (
                <p>
                  <span className="text-muted-foreground">They asked </span>“{loaded.question}”
                </p>
              ) : null}
              <AnswerSourceProvider source={productionAnswers}>
                <AnswerCard answer={loaded.answer} />
              </AnswerSourceProvider>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
