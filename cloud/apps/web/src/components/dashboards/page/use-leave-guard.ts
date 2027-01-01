"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { holdLeaveRequests } from "@/components/app/leave-request";

/** A history entry of this same page, so the browser's Back lands here first. */
const pushGuard = () => window.history.pushState(window.history.state, "", window.location.href);

/** Where a click would take this tab, or null: another tab, a download or this page's own anchors. */
function leavingHref(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement)) return null;
  if ((link.target && link.target !== "_self") || link.hasAttribute("download")) return null;
  const to = new URL(link.href, window.location.href);
  // Another site is a page load, which gets the browser's own prompt.
  if (to.origin !== window.location.origin) return null;
  const path = to.pathname + to.search;
  return path === window.location.pathname + window.location.search ? null : path + to.hash;
}

/**
 * Asks before leaving a page with unsaved changes: any link on the screen
 * (the page's own or the sidebar's), the app's buttons that navigate
 * (`mayLeave`), `requestLeave`, and the browser's Back; a
 * reload or a closed tab gets the browser's own prompt. `leave` goes where
 * the member was heading, `back` unless a link said otherwise, replacing this
 * page's entry when the guard added one rather than adding another beside it.
 */
export function useLeaveGuard(back: string) {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const heading = useRef(back);
  const guarded = useRef(false);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    if (!guarded.current) {
      pushGuard();
      guarded.current = true;
    }
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    const onPop = () => {
      if (!guarded.current) return;
      if (dirty) {
        // Back again onto this page, and ask.
        pushGuard();
        heading.current = back;
        setAsking(true);
      } else {
        // The changes were undone: Back means back.
        guarded.current = false;
        window.history.back();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [dirty, back]);

  useEffect(() => {
    if (!dirty) return;
    const ask = (href: string) => {
      heading.current = href;
      setAsking(true);
    };
    // Captured at the document, so it runs before the link's own navigation.
    const onClick = (event: MouseEvent) => {
      const href = leavingHref(event);
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      ask(href);
    };
    const release = holdLeaveRequests(ask);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      release();
    };
  }, [dirty]);

  const leave = () => {
    setAsking(false);
    setDirty(false);
    const replace = guarded.current;
    guarded.current = false;
    if (replace) router.replace(heading.current);
    else router.push(heading.current);
  };
  return {
    setDirty,
    asking,
    /** Closes the prompt; what's applied from it still goes where the member was heading. */
    close: () => setAsking(false),
    stay: () => {
      heading.current = back;
      setAsking(false);
    },
    leave,
    requestLeave: () => {
      heading.current = back;
      if (dirty) setAsking(true);
      else leave();
    },
  };
}
