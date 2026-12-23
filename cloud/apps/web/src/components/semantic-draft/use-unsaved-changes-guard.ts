"use client";
import { useEffect, useRef } from "react";

export const UNSAVED_CHANGES_MESSAGE = "You have unsaved changes. Leave anyway?";

type Guard = {
  /** Is anything unsaved right now? */
  unsaved: () => boolean;
  /** Links that keep this editor on screen, so leaving by them loses nothing. */
  stays: (from: URL, to: URL) => boolean;
};
const guards = new Set<Guard>();

/** Whether any mounted editor has an edit that isn't saved yet (waiting, debouncing or in flight). */
export const hasUnsavedChanges = () => [...guards].some((guard) => guard.unsaved());

/**
 * Asks before an in-app action that would close the editors (e.g. Chat | Model).
 * True when nothing is unsaved, or the member chose to leave anyway.
 */
export function confirmLeavingUnsaved() {
  return !hasUnsavedChanges() || window.confirm(UNSAVED_CHANGES_MESSAGE);
}

const beforeUnload = (event: BeforeUnloadEvent) => {
  if (!hasUnsavedChanges()) return;
  event.preventDefault();
  // Older browsers show the prompt only with a return value.
  event.returnValue = "";
};

/** One listener for every guard, so a link asks once however many editors are open. */
const click = (event: MouseEvent) => {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element | null)?.closest?.("a[href]");
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download")) return;
  if (link.target && link.target !== "_self") return;
  const from = new URL(window.location.href);
  const to = new URL(link.href, from);
  // Another site unloads this page: `beforeunload` asks instead.
  if (to.origin !== from.origin) return;
  const losing = [...guards].some((guard) => !guard.stays(from, to) && guard.unsaved());
  if (!losing || window.confirm(UNSAVED_CHANGES_MESSAGE)) return;
  event.preventDefault();
  event.stopPropagation();
};

/**
 * The draft editors stay on screen across their own pages (datasets, documents, the
 * Diagram): a link stays when it keeps the path and the draft.
 */
export const sameDraftPage = (from: URL, to: URL) =>
  from.pathname === to.pathname && from.searchParams.get("draft") === to.searchParams.get("draft");

/** A link that only changes the hash stays on the page. */
const samePage = (from: URL, to: URL) => from.pathname === to.pathname && from.search === to.search;

/**
 * Warns before leaving while an edit isn't saved: a reload, closing the tab or
 * an external link (the browser's own prompt), and in-app links such as the
 * sidebar (a confirm). Once every save has landed, nothing asks.
 *
 * `unsaved` may be a function so the check reads the latest state: a field
 * that saves on blur has queued its save by the time the link's click lands.
 * `stays` says which links keep this editor on screen, so they never ask.
 */
export function useUnsavedChangesGuard(
  unsaved: boolean | (() => boolean),
  { stays = samePage }: { stays?: (from: URL, to: URL) => boolean } = {},
) {
  const latest = useRef({ unsaved, stays });
  useEffect(() => {
    latest.current = { unsaved, stays };
  });
  useEffect(() => {
    const guard: Guard = {
      unsaved: () => {
        const value = latest.current.unsaved;
        return typeof value === "function" ? value() : value;
      },
      stays: (from, to) => latest.current.stays(from, to),
    };
    if (!guards.size) {
      window.addEventListener("beforeunload", beforeUnload);
      // Capture phase, so this runs before Next's <Link> navigates.
      document.addEventListener("click", click, true);
    }
    guards.add(guard);
    return () => {
      guards.delete(guard);
      if (guards.size) return;
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, []);
}
