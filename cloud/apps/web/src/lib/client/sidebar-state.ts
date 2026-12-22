"use client";

import { useEffect } from "react";
import { setLocalStorageItem, useLocalStorageItem } from "@/lib/client/browser-state";

export const SIDEBAR_COLLAPSED_KEY = "hypequery-sidebar-collapsed";
export const SIDEBAR_DEFAULT_WIDTH = 224;
export const SIDEBAR_MIN_WIDTH = 160;
export const SIDEBAR_MAX_WIDTH = 400;
export const SIDEBAR_COLLAPSED_WIDTH = 0;

export function normalizeSidebarWidth(width: number) {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return width < 80
    ? SIDEBAR_COLLAPSED_WIDTH
    : Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, width));
}

/** Resolve old per-page collapsed widths without losing their expanded width. */
export function resolveSidebarState(
  collapsed: string | null,
  saved: string | null,
  expanded: string | null,
) {
  const savedWidth = saved === null ? SIDEBAR_DEFAULT_WIDTH : normalizeSidebarWidth(Number(saved));
  const previousWidth =
    expanded === null ? SIDEBAR_DEFAULT_WIDTH : normalizeSidebarWidth(Number(expanded));
  const expandedWidth = savedWidth || previousWidth || SIDEBAR_DEFAULT_WIDTH;
  const isCollapsed =
    collapsed === "true" || (collapsed === null && savedWidth === SIDEBAR_COLLAPSED_WIDTH);
  return { collapsed: isCollapsed, width: isCollapsed ? 0 : expandedWidth, expandedWidth };
}

/** Shared across pages and browser tabs; widths remain specific to each sidebar.
 * Server rendering uses the default until hydration reads localStorage.
 */
export function useSidebarState(widthKey = "hypequery-sidebar-width") {
  const preference = useLocalStorageItem(SIDEBAR_COLLAPSED_KEY);
  const saved = useLocalStorageItem(widthKey);
  const expanded = useLocalStorageItem(`${widthKey}:expanded`);
  const state = resolveSidebarState(preference, saved, expanded);

  useEffect(() => {
    // Adopt the old active-page preference once. Both the navbar and sidebar
    // then subscribe to the same app-wide value through useSyncExternalStore.
    if (preference === null && window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === null) {
      // The initial hydration snapshot uses defaults, so migrate from actual
      // storage rather than overwriting a persisted preference with that snapshot.
      const legacy = resolveSidebarState(
        null,
        window.localStorage.getItem(widthKey),
        window.localStorage.getItem(`${widthKey}:expanded`),
      );
      setLocalStorageItem(SIDEBAR_COLLAPSED_KEY, String(legacy.collapsed));
    }
  }, [preference, widthKey]);

  function setCollapsed(collapsed: boolean) {
    setLocalStorageItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
  }
  function setWidth(next: number) {
    const width = normalizeSidebarWidth(next);
    if (width > 0) setLocalStorageItem(widthKey, String(width));
    setCollapsed(width === 0);
  }
  function toggle() {
    setCollapsed(!state.collapsed);
  }
  /** A new width for a sidebar that never collapses: the app-wide collapse is left alone. */
  function resize(next: number) {
    setLocalStorageItem(widthKey, String(Math.max(SIDEBAR_MIN_WIDTH, normalizeSidebarWidth(next))));
  }

  return { ...state, setCollapsed, setWidth, toggle, resize };
}
