"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

const DURATION_MS = 200;

/**
 * Tiles glide to where they land when the grid's order or sizes change (a
 * drag over another tile, a resize let go), rather than jumping: each moved
 * tile starts where it was and slides to its new place. `signature` names
 * what changes the layout; other renders (rows arriving, a menu opening)
 * only note where tiles are. Off for viewers who ask for reduced motion.
 */
export function useTileFlip(grid: RefObject<HTMLElement | null>, signature: string) {
  const places = useRef(new Map<string, { x: number; y: number }>());
  const last = useRef(signature);

  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const origin = element.getBoundingClientRect();
    const tiles = [...element.querySelectorAll<HTMLElement>(":scope > [data-tile-id]")];
    const moved = last.current !== signature;
    // A glide still running would be measured mid-way: finish it first.
    if (moved) for (const tile of tiles) tile.getAnimations?.().forEach((run) => run.cancel());
    const now = new Map(
      tiles.map((tile) => {
        const box = tile.getBoundingClientRect();
        return [tile.dataset.tileId!, { x: box.left - origin.left, y: box.top - origin.top }];
      }),
    );
    last.current = signature;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (moved && !reduced)
      for (const tile of tiles) {
        const before = places.current.get(tile.dataset.tileId!);
        const after = now.get(tile.dataset.tileId!);
        if (!before || !after) continue;
        const dx = before.x - after.x;
        const dy = before.y - after.y;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        tile.animate?.(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
          { duration: DURATION_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
        );
      }
    places.current = now;
  });
}
