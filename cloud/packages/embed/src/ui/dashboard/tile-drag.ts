/** Drag-and-drop between tiles, as the grid wires it. */
export type DropSide = "before" | "after";
export type TileDrag = {
  /** This tile is being dragged: it shows where it would land. */
  readonly dragging: boolean;
  readonly onStart: () => void;
  /** Another tile is dragged over this one, on this side of its middle. */
  readonly onOver: (side: DropSide) => void;
  /** The drag ended, dropped or not; the grid handles the drop itself. */
  readonly onEnd: () => void;
};

/**
 * Which side of a tile the pointer is on: left or right of its middle, or,
 * for a tile as wide as the grid, above or below it.
 */
export function dropSide(element: HTMLElement, x: number, y: number) {
  const box = element.getBoundingClientRect();
  const grid = element.parentElement?.getBoundingClientRect();
  const fullRow = grid ? box.width > grid.width * 0.9 : false;
  const side: DropSide = fullRow
    ? y < box.top + box.height / 2
      ? "before"
      : "after"
    : x < box.left + box.width / 2
      ? "before"
      : "after";
  return side;
}
