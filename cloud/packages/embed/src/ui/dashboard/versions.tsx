"use client";

import { useEffect, useState } from "react";
import { RiCloseLine as Close } from "@remixicon/react";
import { IconButton } from "../button";
import { Skeleton } from "../skeleton";
import { cn } from "../utils";
import type { DashboardVersion } from "./lib/record";
import type { DashboardSource } from "./source";
import { ErrorNotice } from "../error-notice";

/** A dashboard's history, newest first; picking one previews it. */
export function VersionHistory({
  dashboardId,
  versions,
  current,
  viewing,
  onView,
  onClose,
}: {
  dashboardId: string;
  versions: NonNullable<DashboardSource["versions"]>;
  /** The revision showing now. */
  current: number;
  /** The earlier version being previewed; null for the current one. */
  viewing: number | null;
  onView: (revision: number | null) => void;
  onClose: () => void;
}) {
  const [listed, setListed] = useState<{
    readonly key: string;
    readonly versions: readonly DashboardVersion[] | null;
    readonly error: string | null;
  } | null>(null);
  // Bumped by "Try again" to list the versions again.
  const [attempt, setAttempt] = useState(0);
  const key = `${dashboardId}#${current}#${attempt}`;
  useEffect(() => {
    let live = true;
    versions.list(dashboardId).then(
      (loaded) => live && setListed({ key, versions: loaded, error: null }),
      (cause: unknown) =>
        live && setListed({ key, versions: null, error: (cause as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [versions, dashboardId, key]);
  const shown = listed?.key === key ? listed : null;
  return (
    <nav aria-label="Versions" className="rounded-lg border border-border bg-card p-2 text-base">
      <div className="flex items-center justify-between pb-1 pl-1">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-dim">History</h3>
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Close history"
          className="size-6 text-muted-foreground [&_svg]:size-3.5"
          onClick={onClose}
        >
          <Close aria-hidden />
        </IconButton>
      </div>
      {shown?.error ? (
        <ErrorNotice
          message={shown.error}
          onRetry={() => setAttempt((value) => value + 1)}
          className="px-1"
        />
      ) : null}
      {!shown ? <Skeleton className="h-4 w-32" /> : null}
      <ul className="max-h-60 space-y-0.5 overflow-y-auto">
        {shown?.versions?.map((version) => {
          const latest = version.revision === current;
          const active = viewing === null ? latest : viewing === version.revision;
          return (
            <li key={version.revision}>
              <button
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => onView(latest ? null : version.revision)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-ring",
                  active && "bg-accent-soft",
                )}
              >
                <span className="font-medium">v{version.revision}</span>
                <span className="text-muted-foreground">
                  {version.author === "assistant" ? "Assistant" : "You"} ·{" "}
                  {new Date(version.createdAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
                {latest ? <span className="ml-auto text-text-dim">Current</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
