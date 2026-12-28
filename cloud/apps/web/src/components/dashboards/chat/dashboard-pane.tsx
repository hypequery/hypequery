"use client";

import { PaneHeader } from "@/components/ui/pane-header";
import Link from "next/link";
import { useEffect, useState } from "react";
import { RiCloseLine as Close, RiExternalLinkLine as External } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardView } from "@/components/dashboards/page/dashboard-view";
import { DashboardSkeleton } from "@hypequery/embed/internal/dashboard";
import { DashboardThemeScope } from "@/components/dashboards/theme/dashboard-theme-scope";
import { readDashboardView } from "@/lib/dashboards/client";
import { dashboardHref } from "@/lib/dashboards/routes";
import type { DashboardView as DashboardViewData } from "@/lib/dashboards/view";
import { ErrorNotice } from "@/components/ui/error-notice";

/** What the pane shows: a dashboard at a revision, or one the assistant is still building. */
export type DashboardPaneTarget =
  { readonly id: string; readonly revision: number } | { readonly id: null };

type Loaded = {
  readonly view: DashboardViewData;
  /** Tiles that weren't there at the last revision shown, by order of arrival. */
  readonly entering: ReadonlyMap<string, number>;
};

/**
 * A dashboard beside the chat, the way Claude shows an artifact: it
 * opens while the assistant builds, then shows the live dashboard and reloads
 * at each revision the chat reports, its new tiles fading in one after
 * another. The last revision stays on screen while the next one loads.
 */
export function DashboardPane({
  target,
  onClose,
}: {
  target: DashboardPaneTarget;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Kept with the dashboard it is about, so opening another one doesn't show it.
  const [failure, setFailure] = useState<{
    readonly id: string;
    readonly message: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const id = target.id;
  const revision = target.id === null ? null : target.revision;

  useEffect(() => {
    if (id === null) return;
    let current = true;
    void readDashboardView(id).then((result) => {
      if (!current) return;
      if (!result.ok) {
        setFailure({ id, message: result.message });
        return;
      }
      setFailure(null);
      setLoaded((previous) => {
        const seen = new Set(
          previous?.view.dashboard.id === id
            ? previous.view.dashboard.document.tiles.map((tile) => tile.id)
            : [],
        );
        const added = result.value.dashboard.document.tiles.filter((tile) => !seen.has(tile.id));
        return {
          view: result.value,
          entering: new Map(added.map((tile, index) => [tile.id, index])),
        };
      });
    });
    return () => {
      current = false;
    };
  }, [id, revision, attempt]);

  const close = (
    <IconButton
      type="button"
      variant="ghost"
      tooltip="Close"
      aria-label="Close dashboard"
      className="size-8 [&_svg]:size-4"
      onClick={onClose}
    >
      <Close />
    </IconButton>
  );
  const shown = loaded && loaded.view.dashboard.id === id ? loaded.view : null;
  const error = failure !== null && failure.id === id ? failure.message : null;
  const retry = () => setAttempt((count) => count + 1);

  if (error && !shown)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PaneHeader className="justify-end">{close}</PaneHeader>
        <ErrorNotice message={error} onRetry={retry} className="px-4 py-6" />
      </div>
    );

  if (!shown)
    return (
      <DashboardSkeleton
        label={id === null ? "Building a dashboard" : "Loading dashboard"}
        header={
          <>
            <div className="min-w-0 flex-1">
              <Skeleton className="h-5 w-48 max-w-full" />
            </div>
            {close}
          </>
        }
      />
    );

  return (
    <DashboardThemeScope theme={shown.theme} className="flex min-h-0 flex-1 flex-col">
      {/* The last revision stays on screen, so say that it is behind the chat. */}
      {error ? (
        <ErrorNotice
          message={`This dashboard changed, but the latest version didn't load. ${error}`}
          onRetry={retry}
          className="border-b border-border px-4 py-2"
        />
      ) : null}
      {/* The header's actions show only to the owner; the assistant only builds yours. */}
      {shown.dashboard.mine ? null : <div className="flex justify-end px-2 pt-2">{close}</div>}
      <DashboardView
        // A new revision starts from what was saved; the view and its tiles reload.
        key={`${shown.dashboard.id}:${shown.dashboard.revision}`}
        initial={shown.dashboard}
        catalog={shown.catalog}
        fields={shown.fields}
        canEdit={shown.canEdit}
        enteringTiles={loaded?.entering}
        headerActions={
          <>
            <IconButton
              asChild
              variant="ghost"
              tooltip="Open full page"
              aria-label="Open full page"
              className="size-8 [&_svg]:size-4"
            >
              <Link href={dashboardHref(shown.dashboard.id)} prefetch>
                <External aria-hidden />
              </Link>
            </IconButton>
            {close}
          </>
        }
      />
    </DashboardThemeScope>
  );
}
