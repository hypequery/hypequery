"use client";
import { useEffect, useMemo, useState } from "react";
import type { AnyDataset } from "@/lib/contracts";
import { layoutModel } from "@/lib/datasets/model-canvas";
import {
  parseNodeOffsets,
  withNodeOffsets,
  type NodeOffsets,
} from "@/lib/datasets/model-canvas-offsets";
import { ModelCanvasDiagram } from "./model-canvas-diagram";
import { ModelCanvasControls } from "./model-canvas-controls";
import { useModelCanvasCamera, type CanvasFocusRequest } from "./use-model-canvas-camera";

/** Pan and inspect the model without leaving the canvas. */
export function DataModelCanvas({
  datasets,
  onSelect,
  selectedDataset,
  fullBleed = false,
  focusRequest,
  persistKey,
}: {
  datasets: readonly AnyDataset[];
  onSelect: (dataset: string) => void;
  selectedDataset?: string;
  fullBleed?: boolean;
  focusRequest?: CanvasFocusRequest | null;
  /** When given, where tables were dragged to is remembered under this name. */
  persistKey?: string;
}) {
  const layout = useMemo(() => layoutModel(datasets), [datasets]);
  // Tables the member dragged; the automatic layout still drives fit and reset.
  const [offsets, setOffsets] = useState<NodeOffsets>({});
  const storageKey = persistKey ? `hypequery-model-layout:${persistKey}` : null;
  const [restored, setRestored] = useState<string | null>(null);
  // Restore after mount (server and client markup must agree), then save each drag.
  useEffect(() => {
    if (!storageKey || restored === storageKey) return;
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(storageKey);
    } catch {
      /* a blocked store: tables start where the layout puts them */
    }
    // Always replace: another model's positions must not carry over (and get saved) here.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restores stored positions once per key
    setOffsets(parseNodeOffsets(saved));
    setRestored(storageKey);
  }, [storageKey, restored]);
  useEffect(() => {
    if (!storageKey || restored !== storageKey) return;
    try {
      if (Object.keys(offsets).length)
        window.localStorage.setItem(storageKey, JSON.stringify(offsets));
      else window.localStorage.removeItem(storageKey);
    } catch {
      /* a full store only loses the layout */
    }
  }, [offsets, storageKey, restored]);
  const shown = useMemo(() => withNodeOffsets(layout, offsets), [layout, offsets]);
  const { viewport, camera, dragging, fit, reset, zoomAt, gestures } = useModelCanvasCamera(
    layout,
    focusRequest,
  );

  if (!layout.nodes.length) {
    return (
      <p className="px-4 py-8 text-center text-base text-muted-foreground">
        This version has no datasets.
      </p>
    );
  }

  return (
    <div
      className={`relative flex flex-1 flex-col overflow-hidden bg-bg ${fullBleed ? "min-h-0" : "min-h-[280px] rounded-lg border border-border"}`}
    >
      <ModelCanvasControls
        zoom={camera.zoom}
        zoomAt={zoomAt}
        fit={fit}
        reset={() => {
          setOffsets({});
          reset();
        }}
      />
      <div
        ref={viewport}
        role="region"
        aria-label="Data model diagram"
        tabIndex={0}
        className={`min-h-0 flex-1 touch-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        style={{
          backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
          backgroundSize: `${24 * camera.zoom}px ${24 * camera.zoom}px`,
          backgroundPosition: `${camera.x}px ${camera.y}px`,
        }}
        {...gestures}
      >
        <ModelCanvasDiagram
          layout={shown}
          camera={camera}
          selectedDataset={selectedDataset}
          onSelect={onSelect}
          onMove={(name, dx, dy) =>
            setOffsets((current) => ({
              ...current,
              [name]: { x: (current[name]?.x ?? 0) + dx, y: (current[name]?.y ?? 0) + dy },
            }))
          }
        />
      </div>
    </div>
  );
}
