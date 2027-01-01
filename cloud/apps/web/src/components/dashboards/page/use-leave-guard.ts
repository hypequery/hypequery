"use client";

import { useEffect, useRef, useState } from "react";

/** A history entry of this same page, so the browser's Back lands here first. */
const pushGuard = () => window.history.pushState(window.history.state, "", window.location.href);

/**
 * Asks before leaving a page with unsaved changes: its own links through
 * `requestLeave`, and the browser's Back; a reload or a closed tab gets the
 * browser's own prompt. `goBack` leaves, replacing this page's entry when
 * the guard added one rather than adding another beside it.
 */
export function useLeaveGuard(goBack: (options: { readonly replace: boolean }) => void) {
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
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
        setAsking(true);
      } else {
        // The changes were undone: Back means back.
        guarded.current = false;
        window.history.back();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [dirty]);

  const leave = () => {
    setAsking(false);
    setDirty(false);
    const replace = guarded.current;
    guarded.current = false;
    goBack({ replace });
  };
  return {
    dirty,
    setDirty,
    asking,
    setAsking,
    leave,
    requestLeave: () => (dirty ? setAsking(true) : leave()),
  };
}
