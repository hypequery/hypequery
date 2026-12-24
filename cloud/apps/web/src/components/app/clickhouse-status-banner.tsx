"use client";

import Link from "next/link";
import { useState } from "react";
import {
  RiCloseLine as Close,
  RiErrorWarningLine as CircleAlert,
  RiLoader4Line as LoaderCircle,
} from "@remixicon/react";

import { Button, IconButton } from "@/components/ui/button";
import {
  isWakeFailure,
  useClickHouseWake,
  type ClickHouseWakeState,
  type ClickHouseWakeView,
} from "./use-clickhouse-wake";

const CONNECTION_SETTINGS_HREF = "/settings/clickhouse";

const TITLES: Record<Exclude<ClickHouseWakeView, "hidden" | "waking">, string> = {
  unreachable: "Can't reach ClickHouse",
  rejected: "ClickHouse refused the saved connection",
  unavailable: "Queries are unavailable right now",
};

/**
 * App-wide: wakes the project's ClickHouse as the app opens and says so up
 * front when it can't be reached, instead of on the first chart or question.
 */
export function ClickHouseStatusBanner({
  enabled,
  canConfigure,
}: {
  /** The selected project has a saved connection to ping. */
  enabled: boolean;
  /** The member can change the connection (Settings › ClickHouse). */
  canConfigure: boolean;
}) {
  const wake = useClickHouseWake(enabled);
  return <ClickHouseStatusNotice state={wake} canConfigure={canConfigure} onRetry={wake.retry} />;
}

export function ClickHouseStatusNotice({
  state,
  canConfigure,
  onRetry,
}: {
  state: ClickHouseWakeState;
  canConfigure: boolean;
  onRetry: () => void;
}) {
  // Dismissed for this problem only: a different one shows again.
  const [dismissed, setDismissed] = useState<ClickHouseWakeView | null>(null);
  const { view } = state;
  if (view === "hidden" || view === dismissed) return null;

  if (view === "waking") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex shrink-0 items-center gap-2 border-b border-border bg-card/45 px-4 py-2 text-base text-text-dim"
      >
        <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden />
        <span>
          <span className="font-medium text-foreground">Waking ClickHouse…</span> An idle service
          can take up to 30 seconds to resume. Charts and questions will run once it answers.
        </span>
      </div>
    );
  }

  if (!isWakeFailure(view)) return null;
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-col gap-2 border-b border-amber-500/20 bg-amber-500/[0.06] px-4 py-2 text-base sm:flex-row sm:items-center"
    >
      <CircleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <span className="font-medium text-foreground">{TITLES[view]}</span>
        <span className="text-text-dim">
          {state.message ? ` ${state.message}` : null} Charts and questions will fail until it
          answers.
          {view === "unreachable" ? " Retrying automatically." : null}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1 self-start sm:self-auto">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-base"
          disabled={state.checking}
          onClick={onRetry}
        >
          {state.checking ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : null}
          {state.checking ? "Checking…" : "Retry"}
        </Button>
        {canConfigure && view !== "unavailable" ? (
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-base">
            <Link href={CONNECTION_SETTINGS_HREF}>Connection settings</Link>
          </Button>
        ) : null}
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Dismiss"
          aria-label="Dismiss"
          className="size-7 text-text-dim"
          onClick={() => setDismissed(view)}
        >
          <Close />
        </IconButton>
      </div>
    </div>
  );
}
