"use client";

import { useState } from "react";
import type { DropSide, TileDrag } from "./tile-drag";

type HasId = { readonly id: string };

/** The tiles with one moved to `landing`, its index once moved. */
function withMoved<T extends HasId>(tiles: readonly T[], id: string, landing: number) {
  const moving = tiles.find((tile) => tile.id === id);
  if (!moving) return tiles;
  const rest = tiles.filter((tile) => tile !== moving);
  return [...rest.slice(0, landing), moving, ...rest.slice(landing)];
}

/**
 * Where a dragged tile lands when it is over another: past it once the
 * pointer crosses that tile's middle in the direction of travel, so tiles of
 * different sizes don't swap back and forth under the pointer.
 */
export function landingOver(
  order: readonly HasId[],
  dragged: string,
  over: string,
  side: DropSide,
): number {
  const from = order.findIndex((tile) => tile.id === dragged);
  const at = order.findIndex((tile) => tile.id === over);
  // Moved there, the dragged tile takes the other's place: the rest close up behind it.
  const passed = (at > from && side === "after") || (at < from && side === "before");
  return passed ? at : from;
}

/**
 * Reordering tiles by dragging: `order` is the tiles as shown, with the
 * dragged one where it would land, so the drop is what you see.
 */
export function useTileOrder<T extends HasId>(
  tiles: readonly T[],
  onMove: (tileId: string, position: number) => void,
) {
  /** The tile being dragged, and its index in the dashboard if let go now. */
  const [drag, setDrag] = useState<{ readonly id: string; readonly landing: number } | null>(null);
  const order = drag ? withMoved(tiles, drag.id, drag.landing) : tiles;
  const end = () => setDrag(null);
  return {
    order,
    dragging: drag !== null,
    dragOf: (tile: T): TileDrag => ({
      dragging: drag?.id === tile.id,
      onStart: () => setDrag({ id: tile.id, landing: tiles.indexOf(tile) }),
      onOver: (side) => {
        if (!drag || tile.id === drag.id) return;
        const landing = landingOver(order, drag.id, tile.id, side);
        if (landing !== drag.landing) setDrag({ ...drag, landing });
      },
      onEnd: end,
    }),
    drop: () => {
      const from = tiles.findIndex((tile) => tile.id === drag?.id);
      if (drag && from !== -1 && from !== drag.landing) onMove(drag.id, drag.landing);
      end();
    },
  };
}
