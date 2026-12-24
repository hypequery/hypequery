"use client";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";

const ENDPOINT = "/api/clickhouse/connection/unbounded-checks";
export const UNBOUNDED_WARNING =
  "Check queries will run without time or size limits on your ClickHouse.";

type ConsentState = { allowed: boolean; asked: boolean } | null;

const readConsent = async () =>
  (await requestJson<{ state?: ConsentState }>(ENDPOINT)).state ?? null;

/** The held reason checks give a readonly = 1 user whose profile sets no limits. */
export const NO_LIMITS_REASON = "No limits on your ClickHouse profile";

/**
 * On a member's own ClickHouse user with no limits, an Owner or Admin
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
  const { data: state, setData, error: loadError, reload } = useLoaded(readConsent);
  const { run, running, isRunning, error } = useAsyncAction({
    fallback: "Could not save your choice.",
  });
  const answer = (choice: "allow" | "decline") =>
    void run(
      async () => {
        const body = await requestJson<{ state?: ConsentState }>(
          ENDPOINT,
          withJson("POST", { answer: choice }),
        );
        setData(body.state ?? null);
        if (choice === "allow") await onAllowed();
      },
      { key: choice },
    );

  if (loadError && !state) return <ErrorNotice message={loadError} onRetry={() => void reload()} />;
  // Unknown yet, an upload project, or already allowed (the checks rerun).
  if (!state || state.allowed) return null;
  const allow = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      loading={isRunning("allow")}
      disabled={disabled || running}
      onClick={() => answer("allow")}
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
            loading={isRunning("decline")}
            disabled={disabled || running}
            onClick={() => answer("decline")}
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
