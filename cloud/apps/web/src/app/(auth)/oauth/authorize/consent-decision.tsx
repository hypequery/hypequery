"use client";

import { useState } from "react";
import { RiPlugLine as PlugZap } from "@remixicon/react";

import { PageHeading } from "@/components/app/page-heading";
import { Button } from "@/components/ui/button";

/** A decision whose redirect went to a desktop app, leaving this page open. */
export type ConsentHandoff = { readonly accepted: boolean; readonly redirectTo: string };

const FAILED = "Could not approve the connection.";

/**
 * Whether following this address replaces the page. A web address does. A
 * custom scheme (`claude://…`) is passed to the desktop app registered for it
 * and the browser stays where it is, so nothing would ever clear a loading
 * state.
 */
function replacesPage(redirectTo: string): boolean {
  try {
    const { protocol } = new URL(redirectTo, window.location.href);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return true;
  }
}

/**
 * Posts an approve or deny decision and follows the redirect the server
 * answers with. Both consent forms use it, so they finish the same way.
 */
export function useConsentDecision(endpoint: string) {
  const [authorizing, setAuthorizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<ConsentHandoff | null>(null);

  async function decide(decision: { readonly accept: boolean } & Record<string, unknown>) {
    setAuthorizing(true);
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision),
      });
      const result = (await response.json()) as { redirectTo?: string; error?: string };
      if (!response.ok || !result.redirectTo) throw new Error(result.error ?? FAILED);
      window.location.assign(result.redirectTo);
      // A web redirect is loading now, so the form stays busy until it replaces this page.
      if (!replacesPage(result.redirectTo)) {
        setHandoff({ accepted: decision.accept, redirectTo: result.redirectTo });
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : FAILED);
      setAuthorizing(false);
    }
  }

  return { authorizing, error, setError, handoff, decide };
}

/**
 * What the consent page shows once the decision has gone to a desktop app. The
 * link repeats the hand-off, for a browser that blocked the first one.
 */
export function ConsentFinished({
  clientName,
  handoff,
}: {
  clientName: string;
  handoff: ConsentHandoff;
}) {
  const { accepted, redirectTo } = handoff;
  return (
    <div className="mx-auto w-full max-w-[440px] bg-bg/90 p-7" role="status">
      <PlugZap className="size-5 text-accent" />
      <div className="mt-5">
        <PageHeading title={accepted ? `${clientName} is connected` : "Nothing was connected"} />
      </div>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        {accepted
          ? `You can close this tab and go back to ${clientName}.`
          : `${clientName} was not given access. You can close this tab.`}
      </p>
      <div className="mt-6 border-t border-border pt-4 text-base">
        <p className="text-muted-foreground">
          {accepted
            ? `If ${clientName} didn't open, your browser may have blocked it.`
            : `If ${clientName} is still waiting, your browser may have blocked the reply.`}
        </p>
        <Button asChild variant="outline" className="mt-3 h-9 w-full rounded-md">
          <a href={redirectTo}>{accepted ? `Open ${clientName}` : `Return to ${clientName}`}</a>
        </Button>
      </div>
    </div>
  );
}
