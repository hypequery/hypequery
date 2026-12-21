"use client";

import { useState } from "react";
import { CHART_KINDS } from "../index";
import {
  MAX_TILE_HEIGHT,
  MIN_TILE_HEIGHT,
  type AnalysisTile,
  type TileLayout,
} from "./lib/document";
import type { DashboardEdit } from "./lib/edits";
import { tileHeight } from "./tile-body";

export type Width = NonNullable<TileLayout["w"]>;

/** How close a new height's edge must come to another tile's to land on it. */
const SNAP_PX = 12;

/** How many of the grid's four columns a tile takes: its own, or its chart kind's (KPIs a quarter, tables all, charts half). */
export function tileWidth(tile: Pick<AnalysisTile, "chart" | "layout">): Width {
  return tile.layout?.w ?? CHART_KINDS[tile.chart.type].tile.width;
}

export const WIDTHS: readonly { w: Width; name: string; text: string }[] = [
  { w: 1, name: "Small", text: "¼" },
  { w: 2, name: "Medium", text: "½" },
  { w: 3, name: "Large", text: "¾" },
  { w: 4, name: "Full width", text: "Full" },
];

/** How many grid columns there are now, from the grid's own style. */
function gridColumns(grid: HTMLElement | null) {
  if (!grid) return 4;
  return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length);
}

/**
 * Resizing by the corner: dragging snaps to the grid's columns and to
 * 20px steps of height, showing the new size as an outline over the grid as it
 * goes (`frame`), and saves on release.
 */
export function useTileResize(
  tile: AnalysisTile,
  section: React.RefObject<HTMLElement | null>,
  onEdit: (edit: DashboardEdit) => void,
) {
  const [preview, setPreview] = useState<{
    w: Width;
    height: number;
    /** Where the new size would sit on the grid, in pixels from its top left. */
    frame: { left: number; top: number; width: number; height: number };
  } | null>(null);
  function start(event: React.PointerEvent<HTMLElement>) {
    const element = section.current;
    if (!element) return;
    event.preventDefault();
    const grid = element.parentElement;
    const columns = gridColumns(grid);
    const area = grid?.getBoundingClientRect();
    const column = (area?.width ?? 1) / columns;
    const box = element.getBoundingClientRect();
    const gap = grid ? parseFloat(getComputedStyle(grid).columnGap) || 0 : 0;
    const track = ((area?.width ?? box.width) - gap * (columns - 1)) / columns;
    const frameOf = (w: number, height: number) => ({
      left: box.left - (area?.left ?? 0),
      top: box.top - (area?.top ?? 0),
      width: Math.min(columns, w) * track + (Math.min(columns, w) - 1) * gap,
      height: box.height + height - startHeight,
    });
    const resizesHeight = CHART_KINDS[tile.chart.type].tile.tall;
    const startHeight = tileHeight(tile);
    const origin = { x: event.clientX, y: event.clientY };
    let next = { w: tileWidth(tile), height: startHeight };
    // On a narrow grid a tile shows fewer columns than it keeps: not dragging
    // its width sideways leaves its own width as saved, not the narrow one.
    const shownWidth = Math.min(columns, tileWidth(tile));
    // The other tiles' top and bottom edges, which a new height snaps to.
    const edges = [...(grid?.querySelectorAll<HTMLElement>(":scope > [data-tile-id]") ?? [])]
      .filter((other) => other !== element)
      .flatMap((other) => {
        const { top, bottom } = other.getBoundingClientRect();
        return [top, bottom];
      });
    const move = (moved: PointerEvent) => {
      const dragged = Math.min(
        columns,
        4,
        Math.max(1, Math.round((box.width + moved.clientX - origin.x) / column)),
      );
      const w = (dragged === shownWidth ? tileWidth(tile) : dragged) as Width;
      // Any height, in 20px steps, for charts and tables alike, but one that
      // ends near another tile's edge lands on it: the two line up.
      const stepped = Math.round((startHeight + moved.clientY - origin.y) / 20) * 20;
      const bottom = box.bottom + stepped - startHeight;
      // Not dragged up or down: it keeps its height, never snapping to a neighbour.
      const edge =
        stepped === startHeight
          ? undefined
          : edges.find((line) => Math.abs(line - bottom) <= SNAP_PX);
      const height = resizesHeight
        ? Math.min(
            MAX_TILE_HEIGHT,
            Math.max(
              MIN_TILE_HEIGHT,
              edge === undefined ? stepped : Math.round(startHeight + edge - box.bottom),
            ),
          )
        : startHeight;
      next = { w, height };
      setPreview({ ...next, frame: frameOf(w, height) });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setPreview(null);
      if (next.w === tileWidth(tile) && next.height === startHeight) return;
      onEdit({
        op: "set_tile_layout",
        tileId: tile.id,
        layout: {
          w: next.w,
          ...(next.height !== startHeight || tile.layout?.height ? { height: next.height } : {}),
          ...(tile.layout?.h === 2 && next.height === startHeight ? { h: 2 } : {}),
        },
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }
  return { preview, start };
}
