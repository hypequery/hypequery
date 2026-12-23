"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const MIN_SECONDS = 30;
const MAX_SECONDS = 300;

/**
 * Settings › Connection: how long one query may run on this ClickHouse
 * before it's stopped. Blank is the 30 s default. Saved on its own, without
 * the connection's password.
 */
export function QueryTimeSettings({
  seconds: initial,
  onSaved,
}: {
  /** The saved setting, or null for the default. */
  seconds: number | null;
  onSaved?: (seconds: number | null) => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [text, setText] = useState(initial === null ? "" : String(initial));
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const trimmed = text.trim();
  const parsed = trimmed === "" ? null : Number(trimmed);
  const invalid =
    parsed !== null && (!Number.isInteger(parsed) || parsed < MIN_SECONDS || parsed > MAX_SECONDS);
  const unchanged = parsed === saved;

  return (
    <section aria-labelledby="query-time-heading" className="mt-8 border-t border-border pt-5">
      <h3 id="query-time-heading" className="text-lg font-medium">
        Query time
      </h3>
      <form
        className="mt-4 max-w-md space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (invalid || unchanged) return;
          setWorking(true);
          setMessage(null);
          try {
            const response = await fetch("/api/clickhouse/connection", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ maxQuerySeconds: parsed }),
            });
            const body = (await response.json().catch(() => null)) as { error?: string } | null;
            if (!response.ok) {
              setMessage({ tone: "error", text: body?.error ?? "Could not save. Try again." });
              return;
            }
            setSaved(parsed);
            onSaved?.(parsed);
            setMessage({ tone: "ok", text: "Saved. New queries use it straight away." });
          } catch {
            setMessage({ tone: "error", text: "Could not save. Try again." });
          } finally {
            setWorking(false);
          }
        }}
      >
        <Field
          id="max-query-seconds"
          label="Maximum query time (seconds)"
          hint={
            invalid
              ? `Enter whole seconds from ${MIN_SECONDS} to ${MAX_SECONDS} (5 minutes), or leave it blank.`
              : `How long one query may run before it's stopped. Leave blank for the default (${MIN_SECONDS} seconds), or set up to ${MAX_SECONDS}. A longer limit lets bigger questions finish, but people and AI agents wait longer for an answer, and each query holds your cluster longer. Dashboard tiles load in the background, so they may run for up to 2 minutes either way.`
          }
        >
          <Input
            id="max-query-seconds"
            inputMode="numeric"
            placeholder={String(MIN_SECONDS)}
            value={text}
            disabled={working}
            aria-invalid={invalid || undefined}
            onChange={(event) => {
              setText(event.target.value);
              setMessage(null);
            }}
          />
        </Field>
        <div className="flex items-center gap-3">
          <Button
            type="submit"
            size="sm"
            disabled={invalid || unchanged}
            loading={working}
            loadingText="Saving…"
          >
            Save
          </Button>
          {message ? (
            <p
              role={message.tone === "error" ? "alert" : "status"}
              className={
                message.tone === "error" ? "text-base text-destructive" : "text-base text-text-dim"
              }
            >
              {message.text}
            </p>
          ) : null}
        </div>
      </form>
    </section>
  );
}
