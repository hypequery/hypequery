"use client";
import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import type { CanvasLayout } from "@/lib/datasets/model-canvas";

import {
  CANVAS_MIN_ZOOM,
  fitCanvasCamera,
  zoomCanvasCamera,
  cameraForCanvasNode,
} from "@/lib/datasets/canvas-camera";
export type CanvasFocusRequest = { dataset: string; revision: number };

export function useModelCanvasCamera(
  layout: CanvasLayout,
  focusRequest?: CanvasFocusRequest | null,
) {
  const { width: modelWidth, height: modelHeight } = layout;
  const viewport = useRef<HTMLDivElement>(null);
  const focusedRequest = useRef<typeof focusRequest>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const [camera, setCamera] = useState({ x: 24, y: 24, zoom: 1 });
  const [dragging, setDragging] = useState(false);

  function fit() {
    const box = viewport.current?.getBoundingClientRect();
    if (!box) return;
    setCamera(fitCanvasCamera(layout, box));
  }

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setCamera(fitCanvasCamera({ width: modelWidth, height: modelHeight }, entry.contentRect));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [modelWidth, modelHeight]);

  useEffect(() => {
    if (!focusRequest || focusedRequest.current === focusRequest) return;
    const node = layout.nodes.find((node) => node.name === focusRequest.dataset);
    if (!node) return;
    const frame = window.requestAnimationFrame(() => {
      const box = viewport.current?.getBoundingClientRect();
      if (box) {
        setCamera(cameraForCanvasNode(node, box, CANVAS_MIN_ZOOM));
        focusedRequest.current = focusRequest;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusRequest, layout.nodes]);

  function zoomAt(factor: number, x?: number, y?: number) {
    const box = viewport.current?.getBoundingClientRect();
    if (!box) return;
    const anchorX = x ?? box.width / 2;
    const anchorY = y ?? box.height / 2;
    setCamera((current) => zoomCanvasCamera(current, factor, { x: anchorX, y: anchorY }));
  }

  // A non-passive listener lets the canvas own trackpad gestures rather than scroll the page.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const box = element.getBoundingClientRect();
        const x = event.clientX - box.left;
        const y = event.clientY - box.top;
        setCamera((current) => zoomCanvasCamera(current, Math.exp(-event.deltaY * 0.01), { x, y }));
      } else {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
        setCamera((current) => ({
          ...current,
          x: current.x - event.deltaX * unit,
          y: current.y - event.deltaY * unit,
        }));
      }
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [layout.nodes.length]);

  function reset() {
    const box = viewport.current?.getBoundingClientRect();
    if (box)
      setCamera({
        x: (box.width - layout.width) / 2,
        y: (box.height - layout.height) / 2,
        zoom: 1,
      });
  }
  const gestures: HTMLAttributes<HTMLDivElement> = {
    onPointerDown: (event) => {
      if (event.button !== 0 || drag.current) return;
      suppressClick.current = false;
      drag.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        panX: camera.x,
        panY: camera.y,
        moved: false,
      };
      // Capture on the original target so ordinary clicks still select dataset cards.
      (event.target as Element).setPointerCapture(event.pointerId);
      setDragging(true);
    },
    onPointerMove: (event) => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.hypot(dx, dy) > 4) start.moved = true;
      if (start.moved)
        setCamera((current) => ({ ...current, x: start.panX + dx, y: start.panY + dy }));
    },
    onPointerUp: () => {
      suppressClick.current = drag.current?.moved ?? false;
      drag.current = null;
      setDragging(false);
    },
    onPointerCancel: () => {
      drag.current = null;
      suppressClick.current = true;
      setDragging(false);
    },
    onLostPointerCapture: () => {
      drag.current = null;
      setDragging(false);
    },
    onClickCapture: (event) => {
      if (suppressClick.current) {
        event.stopPropagation();
        suppressClick.current = false;
      }
    },
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget) return;
      const offsets: Record<string, [number, number]> = {
        ArrowLeft: [40, 0],
        ArrowRight: [-40, 0],
        ArrowUp: [0, 40],
        ArrowDown: [0, -40],
      };
      const offset = offsets[event.key];
      if (offset) {
        event.preventDefault();
        const [x, y] = offset;
        setCamera((current) => ({ ...current, x: current.x + x, y: current.y + y }));
      } else if (event.key === "+" || event.key === "=" || event.key === "-") {
        event.preventDefault();
        zoomAt(event.key === "-" ? 1 / 1.2 : 1.2);
      } else if (event.key === "0") {
        event.preventDefault();
        fit();
      }
    },
  };
  return { viewport, camera, dragging, fit, reset, zoomAt, gestures };
}
