"use client";

import { useEffect, useState, type RefObject } from "react";

/** The longest Print waits for tiles still running before printing what it has. */
const PRINT_WAIT_MS = 30_000;

const CHECK_MS = 250;
/** Checks in a row with nothing running: long enough for the last chart to finish drawing. */
const STILL_CHECKS = 3;

/** What fits across A4 and Letter inside the page's margins, in CSS pixels. */
export const PAPER_WIDTH = 700;

/**
 * Printing lays the dashboard out at the paper's width, so charts draw to fit
 * it, and runs every tile, off screen too. It prints once the grid has been
 * still for a moment, and goes back when the print dialog closes. With
 * `shortcut`, ⌘P (Ctrl+P) prints the same way rather than what is drawn so far.
 */
export function usePrinting(grid: RefObject<HTMLElement | null>, shortcut: boolean) {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!shortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "p" || !(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey || !grid.current) return;
      event.preventDefault();
      setPrinting(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [shortcut, grid]);
  useEffect(() => {
    if (!printing) return;
    const started = Date.now();
    let still = 0;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    const timer = setInterval(() => {
      const running = grid.current?.querySelector(
        '[aria-label="Running the query"], [aria-busy="true"]',
      );
      still = running ? 0 : still + 1;
      if (still < STILL_CHECKS && Date.now() - started < PRINT_WAIT_MS) return;
      clearInterval(timer);
      window.print();
    }, CHECK_MS);
    return () => {
      clearInterval(timer);
      window.removeEventListener("afterprint", done);
    };
  }, [printing, grid]);
  return { printing, print: () => setPrinting(true) };
}
