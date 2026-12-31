import { describe, expect, it } from "vitest";
import { clampCamera, frameBounds, projectTransform, zoomAt } from "../client/scene/viewport";

describe("graph camera", () => {
  it("keeps the world location under the pointer unchanged at every zoom", () => {
    const camera = { x: -170, y: 80, zoom: 1.3 }, pointer = { x: 325, y: 207 };
    for (const requested of [0.01, 0.2, 1, 2, 9]) {
      const next = zoomAt(camera, requested, pointer);
      expect((pointer.x - next.x) / next.zoom).toBeCloseTo((pointer.x - camera.x) / camera.zoom, 9);
      expect((pointer.y - next.y) / next.zoom).toBeCloseTo((pointer.y - camera.y) / camera.zoom, 9);
    }
  });
  it("distinguishes readable framing from the explicit schematic fit", () => {
    const bounds = { x: 50, y: 90, width: 6000, height: 4000 }, viewport = { width: 1075, height: 838 };
    expect(frameBounds(bounds, viewport).zoom).toBe(1);
    expect(frameBounds(bounds, viewport, false).zoom).toBeLessThan(0.2);
    const fit = frameBounds(bounds, viewport, false);
    expect(fit.x + (bounds.x + bounds.width / 2) * fit.zoom).toBeCloseTo(viewport.width / 2);
  });
  it("uses one affine transform for project geometry and keeps a world edge recoverable", () => {
    const camera = { x: -500, y: 50, zoom: 2 };
    expect(projectTransform(camera, { x: 300, y: 100 }, 1)).toEqual({ x: 100, y: 250, scale: 2 });
    const bounded = clampCamera({ ...camera, x: -1e8, y: 1e8 }, { x: 0, y: 0, width: 3000, height: 2000 }, { width: 800, height: 600 });
    expect(bounded.x + 3000 * bounded.zoom).toBe(80);
    expect(bounded.y).toBe(520);
  });
});
