"use client";

import { useState } from "react";
import { RiShieldCheckLine as Verified } from "@remixicon/react";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { Button } from "@/components/ui/button";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import { verifiedBy } from "./explain-badges";

/**
 * A reading that follows a verified answer, in "What it found in your
 * definitions": where it came from, and for Editors, Remove. Chat stops
 * following it at once; this answer keeps the reading it was given.
 */
export function VerifiedReading({ part, editor }: { part: ReadingPart; editor: boolean }) {
  const [state, setState] = useState<"idle" | "removing" | "removed">("idle");
  const [error, setError] = useState<string | null>(null);
  const by = verifiedBy(part);
  if (!by) return null;
  const remove = async () => {
    if (!part.verifiedId) return;
    setState("removing");
    setError(null);
    try {
      const response = await draftFetch(null, "/api/assistant/verified-answers", {
        method: "DELETE",
        json: { id: part.verifiedId },
      });
      // Already gone is what Remove asked for.
      if (!response.ok && response.status !== 404)
        throw new Error(await errorOf(response, "Could not remove it."));
      setState("removed");
    } catch (cause) {
      setState("idle");
      setError(cause instanceof Error ? cause.message : "Could not remove it.");
    }
  };
  return (
    <li data-slot="verified-reading" className="flex flex-col gap-1 text-sm">
      <span className="flex items-start gap-2">
        <Verified aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <span className="min-w-0 flex-1">
          {state === "removed" ? (
            <span className="text-muted-foreground">
              Verified answer removed. New questions are read from your definitions again.
            </span>
          ) : (
            <>Verified answer: {by}. Chat reads this the same way each time it&apos;s asked.</>
          )}
        </span>
        {editor && part.verifiedId && state !== "removed" ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-my-1 h-7 px-2 text-muted-foreground"
            disabled={state === "removing"}
            onClick={() => void remove()}
          >
            {state === "removing" ? "Removing…" : "Remove"}
          </Button>
        ) : null}
      </span>
      {error ? <span className="pl-6 text-destructive">{error}</span> : null}
    </li>
  );
}
