"use client";

import { useMemo } from "react";
import { readView, writeView, type DashboardViewState } from "../lib/view-state";
import type { DashboardLocation } from "../source";

/**
 * The viewer's own filters, held in the dashboard's location: the app's
 * URL, so a copied link opens the same view, or memory in the embed. The
 * saved ones are the default; only what differs from them is written.
 */
export function useDashboardView(defaults: DashboardViewState, location: DashboardLocation) {
  const { search } = location;
  const view = useMemo(() => readView(new URLSearchParams(search), defaults), [search, defaults]);
  return {
    view,
    setView: (next: DashboardViewState) =>
      location.replace(writeView(new URLSearchParams(search), next, defaults)),
    /** Drops the view from the location, e.g. once it was saved as the default. */
    showDefault: () => location.replace(writeView(new URLSearchParams(search), defaults, defaults)),
  };
}
