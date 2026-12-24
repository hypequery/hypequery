"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";

const ENDPOINT = "/api/clickhouse/connection/unbounded-checks";
export const UNBOUNDED_WARNING =
  "Check queries will run without time or size limits on your ClickHouse.";

type ConsentState = { allowed: boolean; asked: boolean } | null;

/** The held reason checks give a readonly = 1 user whose profile sets no limits. */
export const NO_LIMITS_REASON = "No limits on your ClickHouse profile";

/**
 * Item 22: on a member's own ClickHouse user with no limits, an Owner or Admin
 * may run the checks anyway, once for the connection. The first time, the
 * assistant asks in the chat; once answered it never asks again, and the card
 * keeps the choice as one action. Upload projects never get here: hypequery
 * always runs checks on its own readers.
 */
export function RunChecksAnyway({
  onAllowed,
  disabled = false,
}: {
  /** Consent is recorded: run the checks again. */
  onAllowed: () => void | Promise<unknown>;
  disabled?: boolean;
}) {
  const [state, setState] = useState<ConsentState | undefined>(undefined);
  const [busy, setBusy] = useState<"allow" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void fetch(ENDPOINT, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { state: null }))
      .then((body: { state?: ConsentState }) => {
        if (active) setState(body.state ?? null);
      })
      .catch(() => {
        if (active) setState(null);
      });
    return () => {
      active = false;
    };
  }, []);

  async function answer(choice: "allow" | "decline") {
    setBusy(choice);
    setError(null);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: choice }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        state?: ConsentState;
        error?: string;
      };
      if (!response.ok) throw new Error(body.error ?? "Could not save your choice.");
      setState(body.state ?? null);
      if (choice === "allow") await onAllowed();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save your choice.");
    } finally {
      setBusy(null);
    }
  }

  // Unknown yet, an upload project, or already allowed (the checks rerun).
  if (!state || state.allowed) return null;
  const allow = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      loading={busy === "allow"}
      disabled={disabled || busy !== null}
      onClick={() => void answer("allow")}
    >
      Run checks anyway
    </Button>
  );
  if (!state.asked)
    return (
      <div role="group" aria-label="Run checks anyway?" className="space-y-2">
        <p>
          Your ClickHouse user sets no query limits, so I couldn&apos;t check these. Run the checks
          anyway? {UNBOUNDED_WARNING}
        </p>
        <div className="flex gap-2">
          {allow}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={busy === "decline"}
            disabled={disabled || busy !== null}
            onClick={() => void answer("decline")}
          >
            Not now
          </Button>
        </div>
        {error ? <ErrorNotice message={error} /> : null}
      </div>
    );
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        {allow}
        <span className="text-muted-foreground">{UNBOUNDED_WARNING}</span>
      </div>
      {error ? <ErrorNotice message={error} /> : null}
    </div>
  );
}
