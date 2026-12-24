"use client";

import { useState } from "react";
import { RiShieldCheckLine as Verified } from "@remixicon/react";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { Button } from "@/components/ui/button";
import { RequestError } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { verifiedBy } from "./explain-badges";

const FAILED = "Could not remove it.";

/**
 * A reading that follows a verified answer, in "What it found in your
 * definitions": where it came from, and for Editors, Remove. Chat stops
 * following it at once; this answer keeps the reading it was given.
 */
export function VerifiedReading({ part, editor }: { part: ReadingPart; editor: boolean }) {
  const [removed, setRemoved] = useState(false);
  const { run, running, error } = useAsyncAction({ fallback: FAILED });
  const by = verifiedBy(part);
  if (!by) return null;
  const { verifiedId } = part;
  const remove = async () => {
    try {
      await draftJson("/api/assistant/verified-answers", {
        method: "DELETE",
        json: { id: verifiedId },
        fallback: FAILED,
      });
    } catch (failure) {
      // Already gone is what Remove asked for.
      if (!(failure instanceof RequestError && failure.status === 404)) throw failure;
    }
    setRemoved(true);
  };
  return (
    <li data-slot="verified-reading" className="flex flex-col gap-1 text-sm">
      <span className="flex items-start gap-2">
        <Verified aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <span className="min-w-0 flex-1">
          {removed ? (
            <span className="text-muted-foreground">
              Verified answer removed. New questions are read from your definitions again.
            </span>
          ) : (
            <>Verified answer: {by}. Chat reads this the same way each time it&apos;s asked.</>
          )}
        </span>
        {editor && verifiedId && !removed ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-my-1 h-7 px-2 text-muted-foreground"
            disabled={running}
            onClick={() => void run(remove)}
          >
            {running ? "Removing…" : "Remove"}
          </Button>
        ) : null}
      </span>
      {error ? <span className="pl-6 text-destructive">{error}</span> : null}
    </li>
  );
}
