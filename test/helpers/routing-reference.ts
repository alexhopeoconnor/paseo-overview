import type { Point, Rect } from "../../client/geometry";

// Frozen copies of the v0.11.1 baseline collision and corridor-search code.
// Tests use these as an independent oracle; they must never call the candidate
// geometry or routing implementations.

const EPSILON = 1e-6;

function inflateRect(rect: Rect, margin: number): Rect {
  return { x: rect.x - margin, y: rect.y - margin, width: rect.width + margin * 2, height: rect.height + margin * 2 };
}

function referenceDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function referencePointInRect(point: Point, rect: Rect, strict = false): boolean {
  const epsilon = strict ? EPSILON : -EPSILON;
  return point.x > rect.x + epsilon && point.x < rect.x + rect.width - epsilon &&
    point.y > rect.y + epsilon && point.y < rect.y + rect.height - epsilon;
}

export function referenceSegmentIntersectsRect(a: Point, b: Point, rectangle: Rect): boolean {
  const rect = inflateRect(rectangle, -EPSILON);
  const dx = b.x - a.x, dy = b.y - a.y;
  let start = 0, end = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [a.x - rect.x, rect.x + rect.width - a.x, a.y - rect.y, rect.y + rect.height - a.y];
  for (let index = 0; index < 4; index++) {
    if (Math.abs(p[index]!) < EPSILON) { if (q[index]! < 0) return false; continue; }
    const ratio = q[index]! / p[index]!;
    if (p[index]! < 0) start = Math.max(start, ratio);
    else end = Math.min(end, ratio);
    if (start > end) return false;
  }
  return true;
}

function referenceVisibilityPath(start: Point, end: Point, obstacles: readonly Rect[], viewport: Rect,
  clear: (a: Point, b: Point) => boolean): Point[] | null {
  const corners = obstacles.flatMap(rect => {
    const expanded = inflateRect(rect, 1);
    return [
      { x: expanded.x, y: expanded.y }, { x: expanded.x + expanded.width, y: expanded.y },
      { x: expanded.x, y: expanded.y + expanded.height }, { x: expanded.x + expanded.width, y: expanded.y + expanded.height },
    ];
  });
  const vertices = [start, end, ...corners.filter(point => referencePointInRect(point, viewport) && !obstacles.some(rect => referencePointInRect(point, rect)))];
  const costs = vertices.map((_, index) => index === 0 ? 0 : Infinity);
  const previous = vertices.map(() => -1);
  const visited = new Set<number>();
  while (visited.size < vertices.length) {
    let current = -1;
    for (let index = 0; index < vertices.length; index++) {
      if (!visited.has(index) && (current < 0 || costs[index]! < costs[current]!)) current = index;
    }
    if (current < 0 || !Number.isFinite(costs[current]!)) return null;
    if (current === 1) {
      const path: Point[] = [];
      for (let index = current; index >= 0; index = previous[index]!) path.unshift(vertices[index]!);
      return path;
    }
    visited.add(current);
    for (let next = 0; next < vertices.length; next++) {
      if (visited.has(next)) continue;
      const candidate = costs[current]! + referenceDistance(vertices[current]!, vertices[next]!);
      if (candidate < costs[next]! && clear(vertices[current]!, vertices[next]!)) {
        costs[next] = candidate; previous[next] = current;
      }
    }
  }
  return null;
}

export function referenceRouteBetweenPoints(start: Point, end: Point, obstacles: readonly Rect[], viewport: Rect): Point[] | null {
  const clear = (a: Point, b: Point) => !obstacles.some(rect => referenceSegmentIntersectsRect(a, b, rect));
  const candidates: Point[][] = [[start, end]];
  const margin = 10;
  const xs = [viewport.x + margin, viewport.x + viewport.width - margin,
    ...obstacles.flatMap(rect => [rect.x - margin, rect.x + rect.width + margin])];
  const ys = [viewport.y + margin, viewport.y + viewport.height - margin,
    ...obstacles.flatMap(rect => [rect.y - margin, rect.y + rect.height + margin])];
  for (const x of xs) candidates.push([start, { x, y: start.y }, { x, y: end.y }, end]);
  for (const y of ys) candidates.push([start, { x: start.x, y }, { x: end.x, y }, end]);
  const usable = candidates.filter(points => points.slice(1, -1).every(point => referencePointInRect(point, viewport)) &&
    points.slice(1).every((point, index) => clear(points[index]!, point)));
  usable.sort((a, b) => a.slice(1).reduce((sum, point, index) => sum + referenceDistance(a[index]!, point), 0) -
    b.slice(1).reduce((sum, point, index) => sum + referenceDistance(b[index]!, point), 0));
  return usable[0] ?? referenceVisibilityPath(start, end, obstacles, viewport, clear);
}

export function referencePathLength(points: readonly Point[]): number {
  return points.slice(1).reduce((sum, point, index) => sum + referenceDistance(points[index]!, point), 0);
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
