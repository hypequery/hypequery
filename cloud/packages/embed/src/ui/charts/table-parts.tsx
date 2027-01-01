"use client";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { TableOptions } from "../../protocol";
import { pageRangeLabel, TABLE_FRAME, TablePager } from "../table";
import { cn } from "../utils";

/** What the answer table and the pivot share: frozen columns, the pager and cell borders. */

/** Where each frozen column sticks: the widths of the ones before it, kept current as they resize. */
export function useFrozenOffsets(frozen: number) {
  const heads = useRef<(HTMLTableCellElement | null)[]>([]);
  const [offsets, setOffsets] = useState<number[]>([]);
  useLayoutEffect(() => {
    const cells = heads.current
      .slice(0, frozen)
      .filter((cell): cell is HTMLTableCellElement => Boolean(cell));
    if (!cells.length || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next: number[] = [];
      let left = 0;
      for (const cell of cells) {
        next.push(left);
        left += cell.getBoundingClientRect().width;
      }
      setOffsets((current) => (current.join() === next.join() ? current : next));
    };
    const observer = new ResizeObserver(measure);
    for (const cell of cells) observer.observe(cell);
    return () => observer.disconnect();
  }, [frozen]);
  return { heads, offsets: frozen ? offsets.slice(0, frozen) : [] };
}

export function frozenStyle(index: number, offsets: readonly number[]): CSSProperties | undefined {
  return index < offsets.length
    ? { position: "sticky", left: offsets[index], zIndex: 1 }
    : undefined;
}

export function Pager({
  page,
  pages,
  size,
  total,
  shown,
  onPage,
}: {
  page: number;
  /** When the host pages, one more than this page while more follow. */
  pages: number;
  size: number;
  /** Null when the host pages and only knows whether more follow. */
  total: number | null;
  /** Rows on this page, when the total isn't known. */
  shown?: number;
  onPage: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <TablePager
      label={pageRangeLabel(page, size, shown ?? size, total)}
      canPrevious={page > 0}
      canNext={page < pages - 1}
      onPrevious={() => onPage(page - 1)}
      onNext={() => onPage(page + 1)}
    />
  );
}

/**
 * A grid's lines, one per cell boundary. Collapsed borders on the sticky
 * header (and frozen columns) are painted twice in Chrome, once with the
 * sticky cells and once with the rest, so with a see-through border colour
 * the header's edge read as a double line. Here the borders are separate:
 * each cell draws its own right and bottom edge, so they move with sticky
 * cells; the last column and row leave theirs to the frame round the
 * scrolling container, which stays put as the table scrolls under it.
 */
const GRID = {
  container: "border border-border",
  table: cn(
    "border-separate border-spacing-0",
    "[&_td]:border-r [&_td]:border-b [&_th]:border-r [&_th]:border-b",
    "[&_td]:border-border [&_th]:border-border",
    "[&_tr>:last-child]:border-r-0 [&_tbody>tr:last-child>td]:border-b-0",
  ),
};

/** A compact table's cells: no padding above and below, where a normal one has a little. */
export const COMPACT_CELL = "py-0";

export const cellBorders = (
  border: TableOptions["border"],
): { readonly container?: string; readonly table?: string } =>
  border === "grid"
    ? GRID
    : border === "none"
      ? { table: "[&_tr]:border-0" }
      : // Row lines: framed above and below like every other table in the app.
        { container: TABLE_FRAME };
