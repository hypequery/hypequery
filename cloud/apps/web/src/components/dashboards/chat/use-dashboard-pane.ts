"use client";

import { useState } from "react";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import { TOOL_ACTIVITY } from "@/lib/chat/activity";
import type { DashboardPaneTarget } from "./dashboard-pane";

/**
 * When the chat's dashboard pane is open, and on what: a skeleton
 * while the assistant is building a dashboard, then the dashboard it last
 * built, changed or opened. Closing keeps it closed until the chat builds,
 * changes or opens a dashboard again, as Claude reopens an artifact the chat
 * changes.
 */
export function useDashboardPane(input: {
  /** Off beside a dashboard's own chat: the dashboard is already open. */
  readonly enabled: boolean;
  readonly busy: boolean;
  /** The chat's current activity label, e.g. "Building a dashboard". */
  readonly activity: string | null;
  /** Open on this dashboard from the start, e.g. from its page's "Edit with chat". */
  readonly initial?: string | null;
}) {
  const [shown, setShown] = useState<{ id: string; revision: number } | null>(
    input.initial ? { id: input.initial, revision: 0 } : null,
  );
  const [closed, setClosed] = useState(false);
  const building = input.busy && input.activity === TOOL_ACTIVITY.create_analysis;
  // Closed stays closed until the chat builds or changes a dashboard again.
  const [seenBuilding, setSeenBuilding] = useState(building);
  if (building !== seenBuilding) {
    setSeenBuilding(building);
    if (building) setClosed(false);
  }
  const pane: DashboardPaneTarget | null =
    !input.enabled || closed ? null : (shown ?? (building ? { id: null } : null));
  const open = (id: string, revision: number) => {
    setShown({ id, revision });
    setClosed(false);
  };
  return {
    pane,
    /**
     * A change the chat just made: show that dashboard at that revision. One
     * it opened (open_analysis) changed nothing, so if it is already shown it
     * stays as it is, without a reload.
     */
    onDashboard: (change: DashboardChange) => {
      // From the latest state: one turn can build one dashboard, then open another.
      setShown((prev) =>
        change.action === "opened" && prev?.id === change.dashboardId
          ? prev
          : { id: change.dashboardId, revision: change.revision },
      );
      setClosed(false);
    },
    /** Open a dashboard from the chat, e.g. a change card's "Open dashboard". */
    open,
    /** After an undo, which saves a new revision: reload what is shown. */
    reload: () => {
      setShown((prev) => (prev ? { ...prev, revision: prev.revision + 1 } : prev));
    },
    close: () => setClosed(true),
  };
}
