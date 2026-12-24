"use client";

import { useEffect, useState } from "react";
import { confirmLeavingUnsaved } from "./use-unsaved-changes-guard";

export type DraftView = "chat" | "model";

const WIDE = "(min-width: 768px)";

/** Whether the window fits two panes; a phone shows one at a time. */
export const isWide = () => window.matchMedia(WIDE).matches;

/**
 * Which of a draft's chat and model shows, and whether both do. A page starts
 * on one of them; anything that needs the other opens it beside the first, or
 * instead of it on a phone.
 */
export function useDraftPanes(initialView: DraftView) {
  const [view, setView] = useState(initialView);
  const [split, setSplit] = useState(false);
  useEffect(() => {
    const viewport = window.matchMedia(WIDE);
    const resize = () => {
      if (!viewport.matches) setSplit(false);
    };
    viewport.addEventListener("change", resize);
    return () => viewport.removeEventListener("change", resize);
  }, []);
  const reveal = (wanted: DraftView) => {
    if (split || view === wanted) return;
    if (isWide()) setSplit(true);
    else setView(wanted);
  };
  const otherOpen = split || view !== initialView;
  /** Opens the pane the page didn't start on, or goes back to the one it did. */
  const toggleOther = () => {
    const splitting = !otherOpen && isWide();
    const next = otherOpen || splitting ? initialView : initialView === "chat" ? "model" : "chat";
    // Hiding the editor closes it: ask first if an edit isn't saved yet.
    const hidesEditor = (split || view === "model") && !splitting && next === "chat";
    if (hidesEditor && !confirmLeavingUnsaved()) return;
    setSplit(splitting);
    setView(next);
  };
  return {
    view,
    split,
    reveal,
    /** Whether the pane the page didn't start on shows: beside the first, or instead of it. */
    otherOpen,
    toggleOther,
  };
}
