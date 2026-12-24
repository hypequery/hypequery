"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import { restoreDashboardVersion } from "@/lib/dashboards/client";
import type { ChangeLine } from "@/lib/dashboards/describe";
import { dashboardHref } from "@/lib/dashboards/routes";
import { cn } from "@/lib/utils";
import { ErrorNotice } from "@/components/ui/error-notice";

/** One dashboard's changes in a turn, from the revision before the first to the last. */
type Group = {
  readonly dashboardId: string;
  readonly title: string;
  readonly created: boolean;
  readonly fromRevision?: number;
  readonly revision: number;
  readonly lines: readonly ChangeLine[];
};

function grouped(changes: readonly DashboardChange[]): Group[] {
  const groups = new Map<string, Group>();
  for (const change of changes) {
    const group = groups.get(change.dashboardId);
    groups.set(change.dashboardId, {
      dashboardId: change.dashboardId,
      title: change.title,
      created: (group?.created ?? false) || change.action === "created",
      fromRevision: group ? group.fromRevision : change.fromRevision,
      revision: change.revision,
      lines: [...(group?.lines ?? []), ...change.summary],
    });
  }
  return [...groups.values()];
}

const MARK: Record<ChangeLine["kind"], string> = {
  "+": "text-success",
  "~": "text-accent",
  "-": "text-destructive",
};

/**
 * What the assistant changed on dashboards in one turn (design "Edit
 * with chat"): a line per change, a link to open it, and Undo on the latest
 * turn, which restores the revision before the turn if no one has saved since.
 */
export function DashboardChangeCard({
  changes,
  latest,
  openedId,
  onUndone,
  onOpen,
}: {
  changes: readonly DashboardChange[];
  /** Only the latest turn's changes can be undone from the chat; History has the rest. */
  latest: boolean;
  /** The dashboard this chat sits beside, which needs no link. */
  openedId?: string;
  /** A group's changes were undone: reload that dashboard. */
  onUndone?: (dashboardId: string) => void;
  /** Opens the dashboard beside the chat instead of on its own page. */
  onOpen?: (dashboardId: string, revision: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {grouped(changes).map((group) => (
        <ChangeGroup
          key={group.dashboardId}
          group={group}
          latest={latest}
          opened={group.dashboardId === openedId}
          onUndone={onUndone}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function ChangeGroup({
  group,
  latest,
  opened,
  onUndone,
  onOpen,
}: {
  group: Group;
  latest: boolean;
  opened: boolean;
  onUndone?: (dashboardId: string) => void;
  onOpen?: (dashboardId: string, revision: number) => void;
}) {
  const [state, setState] = useState<"idle" | "undoing" | "undone">("idle");
  const [error, setError] = useState<string | null>(null);

  const undo = async () => {
    if (group.fromRevision === undefined) return;
    setState("undoing");
    setError(null);
    // Restoring over the turn's last revision is refused (409) if anyone saved since.
    const result = await restoreDashboardVersion(
      group.dashboardId,
      group.fromRevision,
      group.revision,
    );
    if (result.ok) {
      setState("undone");
      onUndone?.(group.dashboardId);
      return;
    }
    setState("idle");
    setError(
      result.status === 409
        ? "This dashboard changed since. Restore an earlier version from its history instead."
        : result.message,
    );
  };

  return (
    <section
      aria-label={`${group.created ? "Created" : "Changed"} ${group.title}`}
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5 text-base"
    >
      {opened ? null : (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-semibold">
            {group.created ? "New dashboard: " : ""}
            {group.title}
          </span>
          {onOpen ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto shrink-0 px-0 text-base font-normal"
              onClick={() => onOpen(group.dashboardId, group.revision)}
            >
              Open dashboard
            </Button>
          ) : (
            <Link
              href={dashboardHref(group.dashboardId)}
              className="shrink-0 text-accent underline-offset-2 hover:underline"
            >
              Open dashboard
            </Link>
          )}
        </div>
      )}
      <ul className="flex flex-col gap-1">
        {group.lines.map((line, index) => (
          <li key={index} className="flex gap-2">
            <span aria-hidden className={cn("w-2 shrink-0 font-semibold", MARK[line.kind])}>
              {line.kind}
            </span>
            <span className="min-w-0">{line.text}</span>
          </li>
        ))}
      </ul>
      {latest && !group.created && group.fromRevision !== undefined ? (
        <div className="flex items-center gap-2 pt-0.5">
          {state === "undone" ? (
            <span className="text-muted-foreground">Undone.</span>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-base"
              loading={state === "undoing"}
              onClick={() => void undo()}
            >
              Undo
            </Button>
          )}
          {error ? <ErrorNotice message={error} /> : null}
        </div>
      ) : null}
    </section>
  );
}
