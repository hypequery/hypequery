import { describe, expect, it } from "vitest";
import {
  fitCanvasCamera,
  zoomCanvasCamera,
  CANVAS_MIN_ZOOM,
  CANVAS_MAX_ZOOM,
} from "./canvas-camera";

describe("canvas camera", () => {
  it("keeps the dataset point underneath the pointer stationary while zooming", () => {
    const camera = { x: -150, y: 80, zoom: 0.75 };
    const anchor = { x: 420, y: 170 };
    const next = zoomCanvasCamera(camera, 1.2, anchor);
    expect((anchor.x - next.x) / next.zoom).toBeCloseTo((anchor.x - camera.x) / camera.zoom);
    expect((anchor.y - next.y) / next.zoom).toBeCloseTo((anchor.y - camera.y) / camera.zoom);
  });
  it("bounds zoom and leaves the camera unchanged at a limit", () => {
    const max = { x: 12, y: -30, zoom: CANVAS_MAX_ZOOM };
    expect(zoomCanvasCamera(max, 20, { x: 10, y: 30 })).toEqual(max);
    expect(zoomCanvasCamera(max, 0.001, { x: 10, y: 30 }).zoom).toBe(CANVAS_MIN_ZOOM);
  });
  it("fits large models inside the viewport and centers without enlarging small models", () => {
    const model = { width: 2000, height: 1000 };
    const view = { width: 1000, height: 600 };
    const camera = fitCanvasCamera(model, view);
    expect(model.width * camera.zoom).toBeLessThanOrEqual(view.width - 64);
    expect(model.height * camera.zoom).toBeLessThanOrEqual(view.height - 80);
    expect(camera.x + (model.width * camera.zoom) / 2).toBe(view.width / 2);
    expect(camera.y + (model.height * camera.zoom) / 2).toBe(view.height / 2);
    expect(fitCanvasCamera({ width: 100, height: 80 }, view).zoom).toBe(1);
  });
});
