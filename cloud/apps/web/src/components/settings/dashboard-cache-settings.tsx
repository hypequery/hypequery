"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const MAX_SECONDS = 86_400;

/**
 * Settings › Dashboards: how long dashboard tiles keep their results
 * for every dataset in the project. Blank is the 60 s default; 0 always runs
 * fresh. The dashboard's Refresh button always runs fresh, whatever is set.
 */
export function DashboardCacheSettings({
  seconds: initial,
  canManage,
}: {
  /** The saved setting, or null for the default. */
  seconds: number | null;
  canManage: boolean;
}) {
  const [saved, setSaved] = useState(initial);
  const [text, setText] = useState(initial === null ? "" : String(initial));
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const trimmed = text.trim();
  const parsed = trimmed === "" ? null : Number(trimmed);
  const invalid =
    parsed !== null && (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_SECONDS);
  const unchanged = parsed === saved;

  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (invalid || unchanged) return;
        setWorking(true);
        setMessage(null);
        try {
          const response = await fetch("/api/settings/dashboard-cache", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ seconds: parsed }),
          });
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          if (!response.ok) {
            setMessage({ tone: "error", text: body?.error ?? "Could not save. Try again." });
            return;
          }
          setSaved(parsed);
          setMessage({ tone: "ok", text: "Saved. New tile results use it straight away." });
        } catch {
          setMessage({ tone: "error", text: "Could not save. Try again." });
        } finally {
          setWorking(false);
        }
      }}
    >
      <Field
        id="dashboard-cache-seconds"
        label="Keep tile results for (seconds)"
        hint={
          invalid
            ? `Enter whole seconds from 0 to ${MAX_SECONDS.toLocaleString("en-US")} (a day).`
            : "Applies to every dataset. Leave blank for the default (60 seconds), or 0 to always run fresh. Refresh on a dashboard always runs fresh."
        }
      >
        <Input
          id="dashboard-cache-seconds"
          inputMode="numeric"
          placeholder="60"
          value={text}
          disabled={!canManage || working}
          aria-invalid={invalid || undefined}
          onChange={(event) => {
            setText(event.target.value);
            setMessage(null);
          }}
        />
      </Field>
      {canManage ? (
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
      ) : (
        <p className="text-base text-text-dim">
          Ask an organisation owner or admin to change this.
        </p>
      )}
    </form>
  );
}
