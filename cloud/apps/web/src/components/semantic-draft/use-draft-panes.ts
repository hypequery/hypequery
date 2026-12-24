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
  return {
    view,
    split,
    reveal,
    toggleSplit: () => {
      // Closing the split on the chat closes the editor: ask first if an edit isn't saved yet.
      if (split && view === "chat" && !confirmLeavingUnsaved()) return;
      setSplit(!split);
    },
  };
}
