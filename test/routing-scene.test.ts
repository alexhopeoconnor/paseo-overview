import { describe, expect, it } from "vitest";
import { full } from "../acceptance/fixture";
import { inflateRect, type Point, type Rect } from "../client/geometry";
import { StableLayout } from "../client/layout";
import type { RouteNode } from "../client/routing";
import { prepareRoutingScene } from "../client/routing-scene";
import { cacheMovingDelegation, planDepthDelegations } from "../client/scene/delegation";
import { sweptBounds } from "../client/scene/depth";
import { referencePointInRect, referenceRouteBetweenPoints, referenceSegmentIntersectsRect, seededRandom } from "./helpers/routing-reference";

function routeMismatch(actual: readonly Point[] | null, expected: readonly Point[] | null): string | null {
  if (actual === null || expected === null) return actual === expected ? null : "one route is null";
  if (actual.length !== expected.length) return `length ${actual.length} differs from ${expected.length}`;
  for (let index = 0; index < actual.length; index++) {
    if (!Object.is(actual[index]!.x, expected[index]!.x) || !Object.is(actual[index]!.y, expected[index]!.y)) {
      return `point ${index} is (${actual[index]!.x}, ${actual[index]!.y}) instead of (${expected[index]!.x}, ${expected[index]!.y})`;
    }
  }
  return null;
}

function clearViolations(path: readonly Point[], obstacles: readonly Rect[], viewport: Rect): string[] {
  const failures: string[] = [];
  for (let index = 1; index < path.length - 1; index++) {
    if (!referencePointInRect(path[index]!, viewport)) failures.push(`interior point ${index} is outside the viewport`);
  }
  for (let index = 1; index < path.length; index++) {
    for (const obstacle of obstacles) {
      if (referenceSegmentIntersectsRect(path[index - 1]!, path[index]!, obstacle)) failures.push(`segment ${index - 1}->${index} intersects an obstacle`);
    }
  }
  return failures;
}

function compareScenario(start: Point, end: Point, obstacles: readonly Rect[], viewport: Rect): void {
  const actual = prepareRoutingScene(obstacles, viewport).route(start, end);
  const expected = referenceRouteBetweenPoints(start, end, obstacles, viewport);
  expect(routeMismatch(actual, expected), JSON.stringify({ start, end, obstacles, viewport })).toBeNull();
  if (actual) expect(clearViolations(actual, obstacles, viewport)).toEqual([]);
}

describe("prepared routing scene", () => {
  it("keeps exact paths through dense short and long detours", () => {
    const viewport = { x: 0, y: 0, width: 400, height: 300 };
    const start = { x: 33, y: 150 }, end = { x: 367, y: 150 };
    const obstacles = Array.from({ length: 48 }, (_, index) =>
      ({ x: 10 + (index % 12) * 32, y: 10 + Math.floor(index / 12) * 8, width: 4, height: 4 }));
    for (const offset of [5, 80]) {
      const walls = [90, 180, 270].map((x, index) =>
        ({ x, y: index === 1 ? 150 - offset : 0, width: 20, height: 150 + offset }));
      compareScenario(start, end, [...walls, ...obstacles], viewport);
    }
  });
  it("matches the frozen corridor search on curated scenarios", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const scenarios: Array<{ start: Point; end: Point; obstacles: Rect[]; viewport: Rect }> = [
      { start: { x: -50, y: 40 }, end: { x: 250, y: 160 }, obstacles: [], viewport },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, obstacles: [{ x: 45, y: 40, width: 10, height: 20 }], viewport },
      { start: { x: 10, y: 10 }, end: { x: 90, y: 90 }, obstacles: [{ x: 45, y: 45, width: 10, height: 10 }], viewport },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, obstacles: [{ x: 50, y: 50, width: 0, height: 0 }], viewport },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, obstacles: [{ x: 30, y: 30, width: 40, height: 10 }, { x: 30, y: 60, width: 40, height: 10 }], viewport },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, obstacles: [{ x: 45, y: 40, width: 10, height: 20 }, { x: 45, y: 40, width: 10, height: 20 }], viewport },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, viewport, obstacles: [
        ...Array.from({ length: 20 }, (_, index) => ({ x: index * 5, y: index % 2 ? 0 : 80, width: 2, height: 10 })),
        { x: 45, y: 40, width: 10, height: 20 },
      ] },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, obstacles: [{ x: Number.NaN, y: 40, width: 10, height: 20 }], viewport },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, obstacles: [{ x: 40, y: -1e15, width: 10, height: 1e15 }], viewport },
      { start: { x: 10, y: 10 }, end: { x: 90, y: 90 }, obstacles: [], viewport: { x: Number.NaN, y: 0, width: 100, height: 100 } },
    ];
    for (const scenario of scenarios) compareScenario(scenario.start, scenario.end, scenario.obstacles, scenario.viewport);
    const walls = [{ x: 90, y: 0, width: 20, height: 230 }, { x: 180, y: 70, width: 20, height: 230 }, { x: 270, y: 0, width: 20, height: 230 }];
    compareScenario({ x: 33, y: 150 }, { x: 367, y: 150 }, walls, { x: 0, y: 0, width: 400, height: 300 });
    compareScenario({ x: 10, y: 10 }, { x: 90, y: 90 }, [{ x: 40, y: -10, width: 20, height: 120 }], viewport);
    const fractionalWalls = [
      { x: 90.1, y: 0.3, width: 20.2, height: 230.4 },
      { x: 180.15, y: 70.25, width: 20.3, height: 230.2 },
      { x: 270.05, y: 0.15, width: 20.4, height: 230.3 },
    ];
    compareScenario({ x: 33.15, y: 150.25 }, { x: 367.35, y: 150.45 }, fractionalWalls, { x: 0.1, y: 0.2, width: 400.3, height: 300.4 });
  });

  it("keeps baseline fractional corner grouping through a multi-corridor fallback", () => {
    const viewport = { x: 0.1, y: 0.2, width: 400.3, height: 300.4 };
    const start = { x: 33.15, y: 150.25 }, end = { x: 367.35, y: 150.45 };
    const walls = [
      { x: 90.1, y: 0.3, width: 20.2, height: 230.4 },
      { x: 180.15, y: 70.25, width: 20.3, height: 230.2 },
      { x: 270.05, y: 0.15, width: 20.4, height: 230.3 },
    ];
    const scene = prepareRoutingScene(walls, viewport);
    const route = scene.route(start, end)!;
    const expected = referenceRouteBetweenPoints(start, end, walls, viewport);
    expect(route.length).toBeGreaterThan(4);
    expect(routeMismatch(route, expected)).toBeNull();
    // inflateRect computes width first; adding it to the already-inflated x/y is
    // not bit-identical to (left + rect.width) + 2 for fractional values.
    const corners = new Set(walls.flatMap(rect => {
      const left = rect.x - 1, top = rect.y - 1, width = rect.width + 2, height = rect.height + 2;
      return [`${left},${top}`, `${left + width},${top}`, `${left},${top + height}`, `${left + width},${top + height}`];
    }));
    for (const point of route.slice(1, -1)) expect(corners.has(`${point.x},${point.y}`)).toBe(true);
  });

  it("matches the frozen corridor search on generated dense, tied and unsafe geometry", () => {
    const random = seededRandom(0x5c3e12);
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const failures: Array<{ case: number; reason: string; scenario: unknown }> = [];
    for (let index = 0; index < 240; index++) {
      const viewport = { x: pick([0, -20, 10]), y: pick([0, -20, 10]), width: pick([0, 1, 60, 120, 400]) + random() * 50, height: pick([0, 1, 60, 120, 400]) + random() * 50 };
      const start = { x: viewport.x + random() * viewport.width - 20, y: viewport.y + random() * viewport.height - 20 };
      const end = { x: viewport.x + random() * viewport.width - 20, y: viewport.y + random() * viewport.height - 20 };
      const obstacles = Array.from({ length: Math.floor(random() * 12) }, () => ({
        x: viewport.x + random() * viewport.width, y: viewport.y + random() * viewport.height,
        width: pick([0, 1, 5, 20, 80, -10]) + random() * 40, height: pick([0, 1, 5, 20, 80, -10]) + random() * 40,
      }));
      const actual = prepareRoutingScene(obstacles, viewport).route(start, end);
      const expected = referenceRouteBetweenPoints(start, end, obstacles, viewport);
      const mismatch = routeMismatch(actual, expected);
      const scenario = { start, end, obstacles, viewport };
      if (mismatch) failures.push({ case: index, reason: mismatch, scenario });
      if (actual) {
        const clear = clearViolations(actual, obstacles, viewport);
        if (clear.length) failures.push({ case: index, reason: clear.join("; "), scenario });
      }
    }
    expect(failures).toEqual([]);
  });

  it("returns owned direct routes and keeps the baseline X-then-Y tie order", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: -50, y: 40 }, end = { x: 250, y: 160 };
    const direct = prepareRoutingScene([], viewport).route(start, end)!;
    expect(direct).toEqual([start, end]);
    expect(direct[0]).not.toBe(start);
    expect(direct[1]).not.toBe(end);
    const tieStart = { x: 10, y: 10 }, tieEnd = { x: 90, y: 90 };
    const tie = prepareRoutingScene([{ x: 45, y: 45, width: 10, height: 10 }], viewport).route(tieStart, tieEnd);
    expect(tie).toEqual([tieStart, { x: 10, y: 10 }, { x: 10, y: 90 }, tieEnd]);
  });

  it("owns every point of a visibility fallback and snapshots obstacles and viewport", () => {
    const viewport = { x: 0, y: 0, width: 400, height: 300 };
    const start = { x: 33, y: 150 }, end = { x: 367, y: 150 };
    const walls = [{ x: 90, y: 0, width: 20, height: 230 }, { x: 180, y: 70, width: 20, height: 230 }, { x: 270, y: 0, width: 20, height: 230 }];
    const scene = prepareRoutingScene(walls, viewport);
    const first = scene.route(start, end)!;
    const original = first.map(point => ({ ...point }));
    expect(first.length).toBeGreaterThan(4);
    const second = scene.route(start, end)!;
    expect(first).not.toBe(second);
    for (let index = 0; index < first.length; index++) expect(first[index]).not.toBe(second[index]);
    first[1]!.x = 9999; first[1]!.y = 9999;
    expect(scene.route(start, end)).toEqual(original);
    expect(second).toEqual(original);
    walls[0]!.x = 500; viewport.x = 500;
    expect(scene.route(start, end)).toEqual(original);
    expect(prepareRoutingScene(walls, viewport).route(start, end)).not.toEqual(original);
  });

  it("preserves null availability when no vertex can reach the endpoint", () => {
    const viewport = { x: 0, y: 0, width: 400, height: 300 };
    const start = { x: 30, y: 150 }, end = { x: 200, y: 150 };
    const sealed = [
      { x: 180, y: 130, width: 40, height: 5 },
      { x: 180, y: 165, width: 40, height: 5 },
      { x: 180, y: 130, width: 5, height: 40 },
      { x: 215, y: 130, width: 5, height: 40 },
    ];
    expect(prepareRoutingScene(sealed, viewport).route(start, end)).toBeNull();
    expect(prepareRoutingScene(sealed, viewport, { incomingPrecheck: false }).route(start, end)).toBeNull();
    expect(referenceRouteBetweenPoints(start, end, sealed, viewport)).toBeNull();
    const manyReachableCorners = [
      ...sealed,
      ...Array.from({ length: 8 }, (_, index) => ({ x: 20 + index * 14, y: index % 2 ? 20 : 260, width: 8, height: 8 })),
    ];
    expect(prepareRoutingScene(manyReachableCorners, viewport).route(start, end)).toBeNull();
    expect(referenceRouteBetweenPoints(start, end, manyReachableCorners, viewport)).toBeNull();
    const open = sealed.filter(rect => rect.y !== 165);
    expect(prepareRoutingScene(open, viewport).route(start, end))
      .toEqual(referenceRouteBetweenPoints(start, end, open, viewport));
  });

  it("keeps available corridor routes identical to the frozen reference", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: 10, y: 50 }, end = { x: 90, y: 50 };
    const obstacles = [{ x: 45, y: 40, width: 10, height: 20 }];
    const route = prepareRoutingScene(obstacles, viewport).route(start, end)!;
    expect(route.length).toBeGreaterThan(2);
    expect(route).toEqual(referenceRouteBetweenPoints(start, end, obstacles, viewport));
    expect(prepareRoutingScene(obstacles, viewport, { incomingPrecheck: false }).route(start, end)).toEqual(route);
    expect(clearViolations(route, obstacles, viewport)).toEqual([]);
  });

  it("reuses cached corner facts without changing later fallback paths", () => {
    const viewport = { x: 0, y: 0, width: 400, height: 300 };
    const walls = [{ x: 90, y: 0, width: 20, height: 230 }, { x: 180, y: 70, width: 20, height: 230 }, { x: 270, y: 0, width: 20, height: 230 }];
    const scene = prepareRoutingScene(walls, viewport);
    const pairs: Array<[Point, Point]> = [
      [{ x: 33, y: 150 }, { x: 367, y: 150 }],
      [{ x: 40, y: 30 }, { x: 350, y: 30 }],
      [{ x: 50, y: 250 }, { x: 350, y: 250 }],
    ];
    for (const [start, end] of pairs) {
      expect(scene.route(start, end)).toEqual(referenceRouteBetweenPoints(start, end, walls, viewport));
    }
  });

  it("does not discard non-finite or out-of-envelope obstacles", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: 8.988465674311579e307, y: 8.988465674311579e307 };
    const end = { x: 9007199254740992, y: -4503599627370496 };
    const extreme = { x: -1e15, y: 1e12, width: 1e15, height: 1e15 };
    expect(prepareRoutingScene([extreme], viewport).route(start, end))
      .toEqual(referenceRouteBetweenPoints(start, end, [extreme], viewport));
    const unsafe = { x: Number.POSITIVE_INFINITY, y: 10, width: 20, height: 20 };
    expect(prepareRoutingScene([unsafe], viewport).route({ x: 0, y: 20 }, { x: 100, y: 20 }))
      .toEqual(referenceRouteBetweenPoints({ x: 0, y: 20 }, { x: 100, y: 20 }, [unsafe], viewport));
  });

  it("reuses one prepared context without sharing route points between results", () => {
    const viewport = { x: 0, y: 0, width: 520, height: 320 };
    const make = (id: string, x: number, y: number): RouteNode => ({ id, position: { x, y },
      body: { x: x - 12, y: y - 12, width: 24, height: 24 }, bounds: { x: x - 14, y: y - 14, width: 28, height: 28 } });
    const moving = (routeNode: RouteNode) => ({ min: routeNode, max: routeNode });
    const source = make("source", 40, 160), targetB = make("target-b", 470, 110), targetC = make("target-c", 470, 220);
    const nodes = new Map([["source", moving(source)], ["target-b", moving(targetB)], ["target-c", moving(targetC)]]);
    const obstacles = [...nodes].map(([, node]) => inflateRect(sweptBounds(node), 5));
    const prepared = prepareRoutingScene(obstacles, viewport);
    const b = cacheMovingDelegation({ id: "ab", source: "source", target: "target-b" }, nodes, viewport, prepared);
    const c = cacheMovingDelegation({ id: "ac", source: "source", target: "target-c" }, nodes, viewport, prepared);
    const legacy = cacheMovingDelegation({ id: "ab", source: "source", target: "target-b" }, nodes, viewport);
    expect(b).toBeDefined(); expect(c).toBeDefined(); expect(legacy).toBeDefined();
    expect(b!.route.points).toEqual(legacy!.route.points);
    expect(b!.sourceSide).toBe(legacy!.sourceSide);
    expect(b!.targetSide).toBe(legacy!.targetSide);
    expect(b!.route.points).not.toBe(c!.route.points);
    for (let index = 0; index < b!.route.points.length; index++) expect(b!.route.points[index]).not.toBe(c!.route.points[index]);
    for (let index = 0; index < b!.route.segments.length; index++) {
      expect(b!.route.segments[index]!.from).toBe(b!.route.points[index]);
      expect(b!.route.segments[index]!.to).toBe(b!.route.points[index + 1]);
    }
    const cBefore = c!.route.points.map(point => ({ ...point }));
    b!.route.points[1]!.x += 100; b!.route.points[1]!.y += 100;
    expect(c!.route.points).toEqual(cBefore);
  });

  it("rebuilds across viewport/range changes and keeps plan results independent", () => {
    const layout = new StableLayout().update(full, 1516, 1164);
    const wide = { x: 8, y: 8, width: 1500, height: 1148 };
    const narrow = { x: 200, y: 200, width: 800, height: 600 };
    const first = planDepthDelegations(layout.projects, full.edges, layout.memberToDisplay, wide);
    const repeat = planDepthDelegations(layout.projects, full.edges, layout.memberToDisplay, wide);
    expect([...repeat.ranges.entries()]).toEqual([...first.ranges.entries()]);
    expect([...repeat.routes.keys()].sort()).toEqual([...first.routes.keys()].sort());
    for (const [id, cached] of first.routes) {
      expect(repeat.routes.get(id)!.route.points).toEqual(cached.route.points);
      expect(repeat.routes.get(id)!.route.points).not.toBe(cached.route.points);
    }
    const changed = planDepthDelegations(layout.projects, full.edges, layout.memberToDisplay, narrow);
    expect([...changed.ranges.entries()]).not.toEqual([...first.ranges.entries()]);
    const sample = [...first.routes].find(([, cached]) => cached.route.points.length > 1)!;
    const changedBefore = changed.routes.get(sample[0])?.route.points.map(point => ({ ...point }));
    sample[1].route.points[0]!.x += 1000;
    if (changedBefore) expect(changed.routes.get(sample[0])!.route.points).toEqual(changedBefore);
  });
});
