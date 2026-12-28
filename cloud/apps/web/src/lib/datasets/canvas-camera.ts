import { NODE_WIDTH, type CanvasNode } from "./model-canvas";

export const CANVAS_MIN_ZOOM = 0.15;
export const CANVAS_MAX_ZOOM = 2;
export type CanvasCamera = { x: number; y: number; zoom: number };
type Size = { width: number; height: number };

/** Fit without enlarging cards beyond their natural size. */
export function fitCanvasCamera(model: Size, viewport: Size): CanvasCamera {
  const zoom = Math.max(
    CANVAS_MIN_ZOOM,
    Math.min(1, (viewport.width - 64) / model.width, (viewport.height - 80) / model.height),
  );
  return {
    x: (viewport.width - model.width * zoom) / 2,
    y: (viewport.height - model.height * zoom) / 2,
    zoom,
  };
}

/** Keep the model point underneath the cursor stationary as zoom changes. */
export function zoomCanvasCamera(
  camera: CanvasCamera,
  factor: number,
  anchor: { x: number; y: number },
): CanvasCamera {
  const zoom = Math.max(CANVAS_MIN_ZOOM, Math.min(CANVAS_MAX_ZOOM, camera.zoom * factor));
  const ratio = zoom / camera.zoom;
  return {
    zoom,
    x: anchor.x - (anchor.x - camera.x) * ratio,
    y: anchor.y - (anchor.y - camera.y) * ratio,
  };
}

/** Center a selected dataset at a readable zoom, fitting tall cards when needed. */
export function cameraForCanvasNode(
  node: CanvasNode,
  viewport: { width: number; height: number },
  minZoom = CANVAS_MIN_ZOOM,
) {
  const zoom = Math.max(
    minZoom,
    Math.min(1, (viewport.width - 64) / NODE_WIDTH, (viewport.height - 120) / node.height),
  );
  return {
    zoom,
    x: viewport.width / 2 - (node.x + NODE_WIDTH / 2) * zoom,
    y: viewport.height / 2 - (node.y + node.height / 2) * zoom,
  };
}
