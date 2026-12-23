"use client";

import { requestJson, withJson } from "@/lib/client/fetch";
import { SecondsSettingForm } from "./seconds-setting-form";

/** The default is also the least that can be set. */
const MIN_SECONDS = 30;
const MAX_SECONDS = 300;

/**
 * Settings › Connection: how long one query may run on this ClickHouse
 * before it's stopped. Saved on its own, without the connection's password.
 */
export function QueryTimeSettings({
  seconds,
  onSaved,
}: {
  /** The saved setting, or null for the default. */
  seconds: number | null;
  onSaved?: (seconds: number | null) => void;
}) {
  return (
    <section
      aria-labelledby="query-time-heading"
      className="mt-8 space-y-4 border-t border-border pt-5"
    >
      <h3 id="query-time-heading" className="text-lg font-medium">
        Query time
      </h3>
      <SecondsSettingForm
        id="max-query-seconds"
        label="Maximum query time (seconds)"
        hint={`How long one query may run before it's stopped. Leave blank for the default (${MIN_SECONDS} seconds), or set up to ${MAX_SECONDS}. A longer limit lets bigger questions finish, but people and AI agents wait longer for an answer, and each query holds your cluster longer. Dashboard tiles load in the background, so they may run for up to 2 minutes either way.`}
        invalidHint={`Enter whole seconds from ${MIN_SECONDS} to ${MAX_SECONDS} (5 minutes), or leave it blank.`}
        savedText="Saved. New queries use it straight away."
        defaultSeconds={MIN_SECONDS}
        min={MIN_SECONDS}
        max={MAX_SECONDS}
        seconds={seconds}
        save={async (next) => {
          await requestJson(
            "/api/clickhouse/connection",
            withJson("PATCH", { maxQuerySeconds: next }),
          );
          onSaved?.(next);
        }}
      />
    </section>
  );
}
