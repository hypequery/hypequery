"use client";

import { useEffect, useState, type RefObject } from "react";

/** The longest Print waits for tiles still running before printing what it has. */
const PRINT_WAIT_MS = 30_000;

/** Printing runs every tile, off screen too, and prints once none in the grid is still running. */
export function usePrinting(grid: RefObject<HTMLElement | null>) {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const started = Date.now();
    const timer = setInterval(() => {
      const running = grid.current?.querySelector(
        '[aria-label="Running the query"], [aria-busy="true"]',
      );
      if (running && Date.now() - started < PRINT_WAIT_MS) return;
      clearInterval(timer);
      setPrinting(false);
      window.print();
    }, 250);
    return () => clearInterval(timer);
  }, [printing, grid]);
  return { printing, print: () => setPrinting(true) };
}
