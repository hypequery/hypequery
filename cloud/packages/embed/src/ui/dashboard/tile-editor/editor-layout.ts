/**
 * How a tile editor lays out its controls and its preview, by the editor's own
 * width (its form is the `@container`), since menus beside it take their share
 * of the window. Narrow, they stack at their full height and scroll as one;
 * from 44rem they sit side by side and each scrolls.
 */
export const EDITOR_GRID =
  "grid min-h-0 min-w-0 flex-1 auto-rows-max gap-5 overflow-y-auto @min-[44rem]:auto-rows-auto @min-[44rem]:overflow-hidden";
export const EDITOR_COLUMNS = "@min-[44rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]";
/** With the fields listed beside them: the controls take what they need, the chart the rest. */
export const EDITOR_PANE_COLUMNS = "grid-cols-[15rem_minmax(0,min(26rem,38%))_minmax(0,1fr)]";
export const EDITOR_CONTROLS =
  "min-w-0 space-y-3 @min-[44rem]:min-h-0 @min-[44rem]:overflow-y-auto @min-[44rem]:pr-2";
export const EDITOR_PREVIEW = "min-w-0 @min-[44rem]:min-h-0 @min-[44rem]:overflow-y-auto";
