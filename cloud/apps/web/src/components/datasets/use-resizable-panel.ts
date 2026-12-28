"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

/** Space the canvas always keeps above the panel. */
const MIN_CANVAS = 140;
/** What the panel may take of its container, leaving the canvas its minimum. */
export const PANEL_MAX_HEIGHT = `calc(100% - ${MIN_CANVAS}px)`;
export const MODEL_PANEL_KEY = "hypequery-model-panel-height";
const DEFAULT_HEIGHT = 320;
const MIN_HEIGHT = 160;
/** How far an arrow key moves the panel's edge. */
const STEP = 24;
/** The container's height until it has been measured. */
const ASSUMED_CONTAINER = 800;

const read = (key: string) => {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
};

/**
 * A bottom panel's height, dragged or nudged from its top edge, kept in the container's
 * bounds and remembered across visits. `handle` spreads onto the separator.
 */
export function useResizablePanel(storageKey: string = MODEL_PANEL_KEY) {
  const container = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [dragging, setDragging] = useState(false);
  // The tallest it can be, for assistive technology: measured as the handle takes focus.
  const [limit, setLimit] = useState(ASSUMED_CONTAINER - MIN_CANVAS);

  // Read after mount so server and client markup agree.
  useEffect(() => {
    const saved = read(storageKey);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restores a stored preference once
    if (saved) setHeight(saved);
  }, [storageKey]);

  const max = useCallback(
    () => Math.max(MIN_HEIGHT, (container.current?.clientHeight ?? ASSUMED_CONTAINER) - MIN_CANVAS),
    [],
  );
  const clamp = useCallback(
    (value: number) => Math.round(Math.max(MIN_HEIGHT, Math.min(max(), value))),
    [max],
  );
  const persist = useCallback(
    (value: number) => {
      try {
        window.localStorage.setItem(storageKey, String(value));
      } catch {
        /* a full or blocked store only loses the preference */
      }
    },
    [storageKey],
  );
  const set = (value: number, remember = true) => {
    const next = clamp(value);
    setHeight(next);
    if (remember) persist(next);
  };

  // A shrinking window can't leave the panel too tall: the panel's max-height (see
  // PANEL_MAX_HEIGHT) holds it below the container, whatever the stored height says.
  const handle = {
    role: "separator" as const,
    tabIndex: 0,
    "aria-orientation": "horizontal" as const,
    "aria-label": "Resize dataset details",
    "aria-valuemin": MIN_HEIGHT,
    "aria-valuemax": limit,
    // CSS holds a height stored in a taller window to the limit; say what shows.
    "aria-valuenow": Math.min(height, limit),
    onFocus: () => setLimit(max()),
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const box = container.current?.getBoundingClientRect();
      if (box) set(box.bottom - event.clientY, false);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      event.currentTarget.releasePointerCapture(event.pointerId);
      setDragging(false);
      persist(height);
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      set(
        event.key === "Home"
          ? max()
          : event.key === "End"
            ? MIN_HEIGHT
            : height + (event.key === "ArrowUp" ? STEP : -STEP),
      );
    },
    onDoubleClick: () => set(DEFAULT_HEIGHT),
  };
  return { container, height, dragging, handle };
}
