"use client";

import { requestJson, withJson } from "@/lib/client/fetch";
import { SecondsSettingForm } from "./seconds-setting-form";

const DEFAULT_SECONDS = 60;
const MAX_SECONDS = 86_400;

/**
 * Settings › Dashboards: how long dashboard tiles keep their results
 * for every dataset in the project. 0 always runs fresh. The dashboard's
 * Refresh button always runs fresh, whatever is set.
 */
export function DashboardCacheSettings({
  seconds,
  canManage,
}: {
  /** The saved setting, or null for the default. */
  seconds: number | null;
  canManage: boolean;
}) {
  return (
    <SecondsSettingForm
      id="dashboard-cache-seconds"
      label="Keep tile results for (seconds)"
      hint={`Applies to every dataset. Leave blank for the default (${DEFAULT_SECONDS} seconds), or 0 to always run fresh. Refresh on a dashboard always runs fresh.`}
      invalidHint={`Enter whole seconds from 0 to ${MAX_SECONDS.toLocaleString("en-US")} (a day).`}
      savedText="Saved. New tile results use it straight away."
      defaultSeconds={DEFAULT_SECONDS}
      min={0}
      max={MAX_SECONDS}
      seconds={seconds}
      canManage={canManage}
      save={(next) =>
        requestJson("/api/settings/dashboard-cache", withJson("PUT", { seconds: next }))
      }
    />
  );
}
