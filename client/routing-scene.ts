import { BOUNDED_PRECISION_LIMIT, distance, EPSILON, pointInRect, segmentIntersectsRect, type Point, type Rect } from "./geometry";

/** A reusable corridor search for one immutable obstacle/viewport snapshot. */
export interface PreparedRoutingScene {
  route(start: Point, end: Point): Point[] | null;
}

export interface PreparedRoutingOptions {
  /** Shared moving-range scenes skip the O(vertices) precheck that static fallbacks use. */
  incomingPrecheck?: boolean;
}

interface IndexedObstacle {
  rect: Rect;
  x0: number; y0: number; x1: number; y1: number;
  order: number;
}

interface BvhNode {
  x0: number; y0: number; x1: number; y1: number;
  left?: BvhNode;
  right?: BvhNode;
  items?: readonly IndexedObstacle[];
}

const LEAF_SIZE = 6;
const INDEX_THRESHOLD = 8;

function buildIndex(items: readonly IndexedObstacle[]): BvhNode {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const item of items) {
    x0 = Math.min(x0, item.x0); y0 = Math.min(y0, item.y0);
    x1 = Math.max(x1, item.x1); y1 = Math.max(y1, item.y1);
  }
  if (items.length <= LEAF_SIZE) return { x0, y0, x1, y1, items };
  const useX = x1 - x0 >= y1 - y0;
  const ordered = [...items].sort((a, b) => {
    const left = useX ? a.x0 + a.x1 : a.y0 + a.y1;
    const right = useX ? b.x0 + b.x1 : b.y0 + b.y1;
    return left - right || a.order - b.order;
  });
  const middle = ordered.length >> 1;
  return { x0, y0, x1, y1, left: buildIndex(ordered.slice(0, middle)), right: buildIndex(ordered.slice(middle)) };
}

function indexHits(node: BvhNode, minX: number, minY: number, maxX: number, maxY: number, a: Point, b: Point): boolean {
  if (node.x1 < minX || node.x0 > maxX || node.y1 < minY || node.y0 > maxY) return false;
  if (node.items) {
    for (const item of node.items) {
      if (item.x1 < minX || item.x0 > maxX || item.y1 < minY || item.y0 > maxY) continue;
      if (segmentIntersectsRect(a, b, item.rect)) return true;
    }
    return false;
  }
  return indexHits(node.left!, minX, minY, maxX, maxY, a, b) ||
    indexHits(node.right!, minX, minY, maxX, maxY, a, b);
}

/** Binary heap ordered by cost, then original vertex index, for deterministic Dijkstra ties. */
class VertexHeap {
  private readonly indices: number[] = [];
  private readonly costs: number[] = [];

  get size(): number { return this.indices.length; }

  push(index: number, cost: number): void {
    let at = this.indices.length;
    this.indices.push(index); this.costs.push(cost);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!this.less(at, parent)) break;
      this.swap(at, parent); at = parent;
    }
  }

  pop(): number {
    const top = this.indices[0]!;
    const index = this.indices.pop()!, cost = this.costs.pop()!;
    if (this.indices.length) {
      this.indices[0] = index; this.costs[0] = cost;
      let at = 0;
      while (true) {
        const left = at * 2 + 1, right = left + 1;
        let smallest = at;
        if (left < this.indices.length && this.less(left, smallest)) smallest = left;
        if (right < this.indices.length && this.less(right, smallest)) smallest = right;
        if (smallest === at) break;
        this.swap(at, smallest); at = smallest;
      }
    }
    return top;
  }

  private less(a: number, b: number): boolean {
    const first = this.costs[a]!, second = this.costs[b]!;
    return first < second || (first === second && this.indices[a]! < this.indices[b]!);
  }

  private swap(a: number, b: number): void {
    const index = this.indices[a]!; this.indices[a] = this.indices[b]!; this.indices[b] = index;
    const cost = this.costs[a]!; this.costs[a] = this.costs[b]!; this.costs[b] = cost;
  }
}

/** Conservative snapshot and reusable search for one obstacle/viewport set. */
export function prepareRoutingScene(obstacles: readonly Rect[], viewport: Rect, options: PreparedRoutingOptions = {}): PreparedRoutingScene {
  const incomingPrecheck = options.incomingPrecheck ?? true;
  const snapshot = obstacles.map(rect => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
  const view = { x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height };
  const xs = [view.x + 10, view.x + view.width - 10];
  const ys = [view.y + 10, view.y + view.height - 10];
  const safe: IndexedObstacle[] = [], unsafe: Rect[] = [];
  for (let order = 0; order < snapshot.length; order++) {
    const rect = snapshot[order]!;
    const x0 = rect.x, y0 = rect.y, x1 = x0 + rect.width, y1 = y0 + rect.height;
    xs.push(x0 - 10, x1 + 10); ys.push(y0 - 10, y1 + 10);
    // Match the exact predicate's fast-path envelope: outside it, clipping
    // ratios can round a disjoint segment onto the boundary.
    if (rect.width - EPSILON * 2 >= 0 && rect.height - EPSILON * 2 >= 0 &&
      Math.abs(x0) <= BOUNDED_PRECISION_LIMIT && Math.abs(y0) <= BOUNDED_PRECISION_LIMIT &&
      Math.abs(x1) <= BOUNDED_PRECISION_LIMIT && Math.abs(y1) <= BOUNDED_PRECISION_LIMIT) {
      safe.push({ rect, x0, y0, x1, y1, order });
    } else unsafe.push(rect);
  }
  let tree: BvhNode | null | undefined;
  const getTree = (): BvhNode | null => {
    if (tree === undefined) tree = safe.length >= INDEX_THRESHOLD ? buildIndex(safe) : null;
    return tree;
  };
  const exactHits = (a: Point, b: Point): boolean => {
    for (const rect of snapshot) if (segmentIntersectsRect(a, b, rect)) return true;
    return false;
  };
  const hits = (a: Point, b: Point): boolean => {
    const bounded = Math.abs(a.x) <= BOUNDED_PRECISION_LIMIT && Math.abs(a.y) <= BOUNDED_PRECISION_LIMIT &&
      Math.abs(b.x) <= BOUNDED_PRECISION_LIMIT && Math.abs(b.y) <= BOUNDED_PRECISION_LIMIT;
    if (!bounded) return exactHits(a, b);
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    const indexed = getTree();
    if (indexed) {
      if (indexHits(indexed, minX, minY, maxX, maxY, a, b)) return true;
    } else {
      for (const item of safe) {
        if (item.x1 < minX || item.x0 > maxX || item.y1 < minY || item.y0 > maxY) continue;
        if (segmentIntersectsRect(a, b, item.rect)) return true;
      }
    }
    for (const rect of unsafe) if (segmentIntersectsRect(a, b, rect)) return true;
    return false;
  };
  const clear = (a: Point, b: Point): boolean => !hits(a, b);
  const cornerVisibility = new Map<number, boolean>();
  const cornerDistance = new Map<number, number>();
  let routeCalls = 0;
  let corners: Point[] | undefined;
  const visibleCorners = (): Point[] => {
    if (corners) return corners;
    const result: Point[] = [];
    for (const rect of snapshot) {
      // Match inflateRect(rect, 1): compute its width first, then add it to x/y.
      const left = rect.x - 1, top = rect.y - 1;
      const width = rect.width + 2, height = rect.height + 2;
      const right = left + width, bottom = top + height;
      for (const point of [{ x: left, y: top }, { x: right, y: top }, { x: left, y: bottom }, { x: right, y: bottom }]) {
        if (pointInRect(point, view) && !snapshot.some(obstacle => pointInRect(point, obstacle))) result.push(point);
      }
    }
    corners = result;
    return result;
  };
  const visibilityPath = (start: Point, end: Point, useCache: boolean, limit = Infinity): Point[] | null => {
    const vertices = [start, end, ...visibleCorners()];
    const count = vertices.length;
    // Directed corner-to-end tests belong to this endpoint pair. Keep their
    // results local even when several relationships share an obstacle snapshot.
    const endVisibility = new Int8Array(count);
    const reachesEnd = (index: number): boolean => {
      if (!endVisibility[index]) endVisibility[index] = clear(vertices[index]!, end) ? 1 : -1;
      return endVisibility[index] === 1;
    };
    if (incomingPrecheck && !vertices.some((_, index) => index >= 2 && reachesEnd(index))) return null;

    // Any visible final leg supplies an upper bound. Dijkstra still visits in
    // (cost, original index) order, including ties. Allow for roundoff over a
    // path of up to count edges when comparing its straight-line lower bound.
    const remaining = vertices.map(vertex => distance(vertex, end));
    let ceiling = limit;
    const bounded = vertices.every(p => Math.abs(p.x) <= BOUNDED_PRECISION_LIMIT && Math.abs(p.y) <= BOUNDED_PRECISION_LIMIT);
    const costs = new Array<number>(count).fill(Infinity);
    const previous = new Array<number>(count).fill(-1);
    const visited = new Uint8Array(count);
    costs[0] = 0;
    const heap = new VertexHeap();
    const clearPair = (from: number, to: number): boolean => {
      // Corner-to-corner clearance is invariant for this scene. Cache it in
      // the exact evaluated direction; reversed endpoints can round differently.
      if (to === 1 && from >= 2) return reachesEnd(from);
      if (!useCache || from < 2 || to < 2) return clear(vertices[from]!, vertices[to]!);
      const key = from * count + to;
      const cached = cornerVisibility.get(key);
      if (cached !== undefined) return cached;
      const value = clear(vertices[from]!, vertices[to]!);
      cornerVisibility.set(key, value);
      return value;
    };
    const step = (from: number, to: number): number => {
      if (!useCache || from < 2 || to < 2) return distance(vertices[from]!, vertices[to]!);
      const key = from * count + to;
      const cached = cornerDistance.get(key);
      if (cached !== undefined) return cached;
      const value = distance(vertices[from]!, vertices[to]!);
      cornerDistance.set(key, value);
      return value;
    };
    heap.push(0, 0);
    while (heap.size) {
      const current = heap.pop();
      if (visited[current]) continue;
      if (current === 1) {
        const path: Point[] = [];
        for (let index = current; index >= 0; index = previous[index]!) path.push({ x: vertices[index]!.x, y: vertices[index]!.y });
        path.reverse();
        return path;
      }
      visited[current] = 1;
      const cost = costs[current]!;
      if (cost + remaining[current]! > ceiling) continue;
      for (let next = 0; next < count; next++) {
        if (visited[next]) continue;
        if (cost >= costs[next]! || cost + remaining[next]! > ceiling) continue;
        const candidate = cost + step(current, next);
        if (!(candidate < costs[next]!) || candidate + remaining[next]! > ceiling) continue;
        if (clearPair(current, next)) {
          costs[next] = candidate; previous[next] = current; heap.push(next, candidate);
          const viaEnd = candidate + remaining[next]!;
          if (bounded && viaEnd < ceiling && (next === 1 || reachesEnd(next))) {
            ceiling = Math.min(ceiling, viaEnd + Math.max(1, viaEnd) * Number.EPSILON * count * 8);
          }
        }
      }
    }
    return null;
  };
  return {
    route(start: Point, end: Point): Point[] | null {
      routeCalls++;
      if (clear(start, end)) return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];
      let best: Point[] | null = null, bestLength = Infinity;
      const consider = (first: Point, second: Point): void => {
        if (!pointInRect(first, view) || !pointInRect(second, view)) return;
        if (!clear(start, first) || !clear(first, second) || !clear(second, end)) return;
        const length = distance(start, first) + distance(first, second) + distance(second, end);
        if (best === null || length < bestLength) {
          best = [{ x: start.x, y: start.y }, first, second, { x: end.x, y: end.y }];
          bestLength = length;
        }
      };
      for (const x of xs) consider({ x, y: start.y }, { x, y: end.y });
      for (const y of ys) consider({ x: start.x, y }, { x: end.x, y });
      if (best) return best;
      // On dense layouts, first look within a short detour of the direct
      // distance. The lower bound excludes only paths longer than this budget.
      // Fall back to the full search when there is no such path. Preserve the
      // original cost/index ordering even for exactly tied alternatives.
      if (safe.length >= 48 && !unsafe.length &&
          [start, end].every(p => Math.abs(p.x) <= BOUNDED_PRECISION_LIMIT && Math.abs(p.y) <= BOUNDED_PRECISION_LIMIT)) {
        const direct = distance(start, end);
        const budget = direct + Math.max(24, direct * 0.12);
        const near = visibilityPath(start, end, routeCalls > 1, budget);
        const margin = Math.max(EPSILON, budget * Number.EPSILON * (4 * safe.length + 2) * 8);
        if (near && near.slice(1).reduce((sum, p, i) => sum + distance(near[i]!, p), 0) < budget - margin) return near;
      }
      return visibilityPath(start, end, routeCalls > 1);
    },
  };
}
