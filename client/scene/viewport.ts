import type { GraphCamera } from "../../shared/renderer";
import type { Point, Rect } from "../geometry";

export const MIN_GRAPH_ZOOM = 0.04;
export const MAX_GRAPH_ZOOM = 4;
export const READABLE_GRAPH_ZOOM = 1;

/** Camera translation is in CSS pixels; layout remains in stable world units. */
export function zoomAt(camera: GraphCamera, requested: number, anchor: Point): GraphCamera {
  const zoom = Math.max(MIN_GRAPH_ZOOM, Math.min(MAX_GRAPH_ZOOM, Number.isFinite(requested) ? requested : camera.zoom));
  const ratio = zoom / camera.zoom;
  return { x: anchor.x - (anchor.x - camera.x) * ratio, y: anchor.y - (anchor.y - camera.y) * ratio, zoom };
}

export function frameBounds(bounds: Rect, viewport: { width: number; height: number }, readable = true): GraphCamera {
  const fit = Math.min((viewport.width - 64) / Math.max(1, bounds.width), (viewport.height - 96) / Math.max(1, bounds.height), 1.35);
  const zoom = Math.max(readable ? READABLE_GRAPH_ZOOM : MIN_GRAPH_ZOOM, fit);
  return { x: viewport.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: viewport.height / 2 - (bounds.y + bounds.height / 2) * zoom, zoom };
}

/** Keep an edge of the world reachable, including worlds smaller than the view. */
export function clampCamera(camera: GraphCamera, world: Rect, viewport: { width: number; height: number }): GraphCamera {
  const margin = Math.min(80, viewport.width / 3, viewport.height / 3);
  return { ...camera,
    x: Math.max(margin - (world.x + world.width) * camera.zoom, Math.min(viewport.width - margin - world.x * camera.zoom, camera.x)),
    y: Math.max(margin - (world.y + world.height) * camera.zoom, Math.min(viewport.height - margin - world.y * camera.zoom, camera.y)) };
}

export function projectTransform(camera: GraphCamera, origin: Point, scale = 1): { x: number; y: number; scale: number } {
  return { x: camera.x + origin.x * camera.zoom, y: camera.y + origin.y * camera.zoom, scale: scale * camera.zoom };
}
