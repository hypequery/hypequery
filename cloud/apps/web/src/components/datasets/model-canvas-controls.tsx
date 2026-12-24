import {
  RiFullscreenLine as Maximize,
  RiSubtractLine as Minus,
  RiAddLine as Plus,
  RiArrowGoBackLine as RotateCcw,
} from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM } from "@/lib/datasets/canvas-camera";

export function ModelCanvasControls({
  zoom,
  zoomAt,
  fit,
  reset,
}: {
  zoom: number;
  zoomAt: (factor: number) => void;
  fit: () => void;
  reset: () => void;
}) {
  return (
    <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-border bg-bg/95 p-1 shadow-none">
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Zoom out"
        className="size-8"
        aria-label="Zoom out"
        disabled={zoom <= CANVAS_MIN_ZOOM}
        onClick={() => zoomAt(1 / 1.2)}
      >
        <Minus />
      </IconButton>
      <span aria-live="polite" className="w-12 text-center font-mono text-base text-text-dim">
        {Math.round(zoom * 100)}%
      </span>
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Zoom in"
        className="size-8"
        aria-label="Zoom in"
        disabled={zoom >= CANVAS_MAX_ZOOM}
        onClick={() => zoomAt(1.2)}
      >
        <Plus />
      </IconButton>
      <span className="mx-1 h-5 w-px bg-border" />
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Fit model to canvas"
        className="size-8"
        aria-label="Fit model to canvas"
        onClick={fit}
      >
        <Maximize />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Reset zoom"
        className="size-8"
        aria-label="Reset zoom"
        onClick={reset}
      >
        <RotateCcw />
      </IconButton>
    </div>
  );
}
