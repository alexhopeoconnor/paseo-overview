import { boundaryPoint, distance, inflateRect, lerp, segmentIntersectsRect, segmentsCross, type Point, type Rect } from "./geometry";
import { prepareRoutingScene } from "./routing-scene";

export type PathSegment =
  | { kind: "line"; from: Point; to: Point }
  | { kind: "cubic"; from: Point; control1: Point; control2: Point; to: Point };

export interface RoutedEdge {
  id: string;
  source: string;
  target: string;
  kind: "membership" | "delegation";
  /** Membership routes are project-local. Delegation routes are canvas-global. */
  projectId: string | null;
  segments: readonly PathSegment[];
  points: readonly Point[];
  length: number;
  /** A fully occluded endpoint has no truthful visible route. */
  unroutable?: true;
}

export interface RouteNode { id: string; position: Point; body: Rect; bounds: Rect; labelBounds?: Rect; controlBounds?: Rect }
export interface RouteConflict { edgeId: string; nodeId?: string; otherEdgeId?: string }

function pointLineDistance(point: Point, a: Point, b: Point): number {
  const length = distance(a, b);
  if (length < 1e-8) return distance(point, a);
  return Math.abs((b.x - a.x) * (a.y - point.y) - (a.x - point.x) * (b.y - a.y)) / length;
}

/** Adaptive subdivision bounds curve deviation from the tested polyline. */
export function flattenSegments(segments: readonly PathSegment[], tolerance = 0.2): Point[] {
  const points: Point[] = [];
  function cubic(a: Point, b: Point, c: Point, d: Point, depth: number) {
    const excess = distance(a, b) + distance(b, c) + distance(c, d) - distance(a, d);
    if (depth >= 14 || (Math.max(pointLineDistance(b, a, d), pointLineDistance(c, a, d)) <= tolerance && excess <= tolerance)) {
      points.push(d); return;
    }
    const ab = lerp(a, b, 0.5), bc = lerp(b, c, 0.5), cd = lerp(c, d, 0.5);
    const abc = lerp(ab, bc, 0.5), bcd = lerp(bc, cd, 0.5), middle = lerp(abc, bcd, 0.5);
    cubic(a, ab, abc, middle, depth + 1);
    cubic(middle, bcd, cd, d, depth + 1);
  }
  for (const segment of segments) {
    if (!points.length || distance(points[points.length - 1]!, segment.from) > 1e-6) points.push(segment.from);
    if (segment.kind === "line") points.push(segment.to);
    else cubic(segment.from, segment.control1, segment.control2, segment.to, 0);
  }
  return points;
}

export function routedEdge(input: Omit<RoutedEdge, "points" | "length">): RoutedEdge {
  const points = flattenSegments(input.segments);
  return { ...input, points, length: points.slice(1).reduce((sum, point, index) => sum + distance(points[index]!, point), 0) };
}

export function pointAlongRoute(route: Pick<RoutedEdge, "points" | "length">, progress: number): Point {
  if (!route.points.length) return { x: 0, y: 0 };
  let remaining = Math.max(0, Math.min(1, progress)) * route.length;
  for (let index = 1; index < route.points.length; index++) {
    const a = route.points[index - 1]!, b = route.points[index]!, length = distance(a, b);
    if (remaining <= length) return lerp(a, b, length ? remaining / length : 0);
    remaining -= length;
  }
  return { ...route.points[route.points.length - 1]! };
}

export function findUnrelatedNodeIntersections(edges: readonly RoutedEdge[], nodes: readonly RouteNode[], clearance = 1): RouteConflict[] {
  const conflicts: RouteConflict[] = [];
  // These rectangles are fixed for one layout attempt. Build them once per
  // node instead of allocating them for every edge/node pair.
  const obstacles = nodes.map(node => {
    const controls = node.controlBounds ? [inflateRect(node.controlBounds, clearance + 0.2)] : [];
    const all = [inflateRect(node.body, clearance + 0.2)];
    if (node.labelBounds) all.push(inflateRect(node.labelBounds, clearance + 0.2));
    return { id: node.id, controls, all: all.concat(controls) };
  });
  for (const edge of edges) for (const node of obstacles) {
    const bounds = node.id === edge.source || node.id === edge.target ? node.controls : node.all;
    for (let i = 1; i < edge.points.length; i++) {
      if (!bounds.some(rect => segmentIntersectsRect(edge.points[i - 1]!, edge.points[i]!, rect))) continue;
      conflicts.push({ edgeId: edge.id, nodeId: node.id });
      break;
    }
  }
  return conflicts;
}

export function findOwnershipCrossings(edges: readonly RoutedEdge[]): RouteConflict[] {
  const conflicts: RouteConflict[] = [];
  for (let first = 0; first < edges.length; first++) for (let second = first + 1; second < edges.length; second++) {
    const a = edges[first]!, b = edges[second]!;
    if (a.projectId !== b.projectId) continue;
    let crossed = false;
    for (let ai = 1; ai < a.points.length && !crossed; ai++) for (let bi = 1; bi < b.points.length; bi++) {
      if (segmentsCross(a.points[ai - 1]!, a.points[ai]!, b.points[bi - 1]!, b.points[bi]!)) { crossed = true; break; }
    }
    if (crossed) conflicts.push({ edgeId: a.id, otherEdgeId: b.id });
  }
  return conflicts;
}

/** Visible delegation routes avoid all unrelated nodes, even through multiple corridors. */
export function routeDelegation(input: {
  id: string; source: RouteNode; target: RouteNode; obstacles: readonly Rect[]; viewport: Rect;
}): RoutedEdge {
  const { source, target } = input;
  const start = boundaryPoint(source.body, target.position, 3);
  const end = boundaryPoint(target.body, source.position, 3);
  const obstacles = [
    ...input.obstacles.map(rect => inflateRect(rect, 5)),
    // A detour must not turn back through its own endpoint's body or project label.
    inflateRect(source.body, 1), inflateRect(target.body, 1),
    ...[source.labelBounds, target.labelBounds].flatMap(rect => rect ? [inflateRect(rect, 5)] : []),
    ...[source.controlBounds, target.controlBounds].flatMap(rect => rect ? [inflateRect(rect, 5)] : []),
  ];
  const path = routeBetweenPoints(start, end, obstacles, input.viewport);
  // An unavailable corridor is explicit: no misleading line through an unrelated node.
  return routedEdge({ id: input.id, source: source.id, target: target.id, kind: "delegation", projectId: null,
    ...(!path ? { unroutable: true as const } : {}),
    segments: path ? path.slice(1).map((to, index) => ({ kind: "line" as const, from: path[index]!, to })) : [] });
}

/** Shared static corridor search; callers provide already-inflated obstacles. */
export function routeBetweenPoints(start: Point, end: Point, obstacles: readonly Rect[], viewport: Rect): Point[] | null {
  // Keep the legacy direct shortcut and its endpoint object identity.
  if (!obstacles.some(rect => segmentIntersectsRect(start, end, rect))) return [start, end];
  // The indexed solver matches the baseline search exactly; only endpoint
  // identity is restored for existing callers.
  const path = prepareRoutingScene(obstacles, viewport).route(start, end);
  if (!path) return null;
  path[0] = start;
  path[path.length - 1] = end;
  return path;
}
