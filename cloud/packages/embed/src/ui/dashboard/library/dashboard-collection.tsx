"use client";

import { useState, type ReactNode } from "react";
import { RiAddLine as Plus } from "@remixicon/react";
import { Button } from "../../button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../tabs";
import { cn } from "../../utils";
import type { DashboardCardData } from "./dashboard-card";

export type DashboardTab = "mine" | "shared";

/** Mine, unless the person has none of their own and others have shared some. */
export function initialDashboardTab(dashboards: readonly DashboardCardData[]): DashboardTab {
  return dashboards.some((dashboard) => dashboard.mine) ||
    !dashboards.some((dashboard) => dashboard.shared && !dashboard.mine)
    ? "mine"
    : "shared";
}

/**
 * A dashboards list (decision 0022 §5), as the app's Dashboards page and
 * the embed's panel show it: the person's own under Mine, those others
 * shared under Shared with me (read-only, which they can duplicate), each as
 * a card, with a "New dashboard" card at the end of Mine. The surface draws
 * the cards and owns the search box and its own "New" button.
 */
export function DashboardCollection<T extends DashboardCardData>({
  dashboards,
  query = "",
  filtered = false,
  canEdit,
  creating = false,
  onCreate,
  renderCard,
  emptyAction,
  newHint,
  gridClassName = "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
  wrapGrid = (grid) => grid,
}: {
  dashboards: readonly T[];
  /** The search box's text; cards whose titles don't contain it are left out. */
  query?: string;
  /** The host has already left some out (by tag), so an empty list isn't "none yet". */
  filtered?: boolean;
  /** Make one's own dashboards. */
  canEdit: boolean;
  creating?: boolean;
  onCreate?: () => void;
  renderCard: (dashboard: T) => ReactNode;
  /** A way to the chat, after "No dashboards yet…" under Mine. Without it, chat isn't offered. */
  emptyAction?: ReactNode;
  /** Under "New dashboard", e.g. “or ask chat: …”. */
  newHint?: ReactNode;
  /** The grid's columns: by the viewport in the app, by the embed's own width in the embed. */
  gridClassName?: string;
  /** Wraps the grid, e.g. in the project's dashboard theme. */
  wrapGrid?: (grid: ReactNode) => ReactNode;
}) {
  const [tab, setTab] = useState<DashboardTab>(() => initialDashboardTab(dashboards));
  const needle = query.trim().toLowerCase();
  const matching = needle
    ? dashboards.filter((dashboard) => dashboard.title.toLowerCase().includes(needle))
    : dashboards;
  const lists: Record<DashboardTab, readonly T[]> = {
    mine: matching.filter((dashboard) => dashboard.mine),
    shared: matching.filter((dashboard) => dashboard.shared && !dashboard.mine),
  };
  const shown = lists[tab];
  const creatable = canEdit && tab === "mine" && onCreate !== undefined;

  // The "New dashboard" card already says an empty Mine is empty, unless there's a chat to offer.
  const showEmpty =
    shown.length === 0 && (Boolean(needle) || filtered || !creatable || Boolean(emptyAction));
  const emptyMessage = needle
    ? `No dashboards match “${query.trim()}”.`
    : filtered
      ? "No dashboards match."
      : tab === "shared"
        ? "Nothing shared with you yet."
        : canEdit && emptyAction
          ? "No dashboards yet. Ask chat to make one, or start blank."
          : "No dashboards yet.";

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as DashboardTab)}>
      <TabsList aria-label="Filter dashboards">
        {(
          [
            ["mine", "Mine"],
            ["shared", "Shared with me"],
          ] as const
        ).map(([value, label]) => (
          <TabsTrigger key={value} value={value}>
            {label}{" "}
            <span className="ml-1 font-normal text-muted-foreground">{lists[value].length}</span>
          </TabsTrigger>
        ))}
      </TabsList>
      {(["mine", "shared"] as const).map((value) => (
        <TabsContent key={value} value={value} className="pt-5">
          {showEmpty ? (
            <p role="status" className="pb-4 text-base text-muted-foreground">
              {emptyMessage}
              {canEdit && !needle && !filtered && tab === "mine" && emptyAction ? (
                <> {emptyAction}</>
              ) : null}
            </p>
          ) : null}
          {shown.length || creatable
            ? wrapGrid(
                <ul className={cn("grid gap-4", gridClassName)}>
                  {shown.map((dashboard) => (
                    <li key={dashboard.id} className="flex flex-col [&>*]:flex-1">
                      {renderCard(dashboard)}
                    </li>
                  ))}
                  {creatable ? (
                    <li className="flex">
                      <Button
                        size="default"
                        variant="ghost"
                        onClick={onCreate}
                        disabled={creating}
                        className="h-auto min-h-[220px] flex-1 flex-col whitespace-normal rounded-xl border-[1.5px] border-dashed border-border-strong px-4 text-base font-normal text-muted-foreground hover:bg-bg-alt [&_svg]:size-[18px]"
                      >
                        <Plus aria-hidden="true" />
                        New dashboard
                        {newHint ? (
                          <span className="text-base text-text-dim">{newHint}</span>
                        ) : null}
                      </Button>
                    </li>
                  ) : null}
                </ul>,
              )
            : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}
