import type { Point, Rect } from "../client/geometry";
import { describe, expect, it } from "vitest";
import { findOwnershipCrossings, findUnrelatedNodeIntersections, pointAlongRoute, routeBetweenPoints, routeDelegation, routedEdge } from "../client/routing";
import { referencePointInRect, referenceRouteBetweenPoints, referenceSegmentIntersectsRect, seededRandom } from "./helpers/routing-reference";

describe("routed graph edges", () => {
  it("checks the actual curved route rather than its endpoint chord", () => {
    const route = routedEdge({ id: "curve", source: "a", target: "b", kind: "membership", projectId: "p", segments: [
      { kind: "cubic", from: { x: 0, y: 0 }, control1: { x: 0, y: 100 }, control2: { x: 100, y: 100 }, to: { x: 100, y: 0 } },
    ] });
    const obstacle = { id: "other", position: { x: 50, y: 75 }, body: { x: 45, y: 70, width: 10, height: 10 }, bounds: { x: 45, y: 70, width: 10, height: 10 } };
    expect(findUnrelatedNodeIntersections([route], [obstacle])).toEqual([{ edgeId: "curve", nodeId: "other" }]);
    expect(route.points.length).toBeGreaterThan(10);
  });
  it("moves pulses by route distance across segments of different lengths", () => {
    const route = routedEdge({ id: "path", source: "a", target: "b", kind: "membership", projectId: "p", segments: [
      { kind: "line", from: { x: 0, y: 0 }, to: { x: 10, y: 0 } },
      { kind: "line", from: { x: 10, y: 0 }, to: { x: 10, y: 90 } },
    ] });
    expect(route.length).toBe(100);
    expect(pointAlongRoute(route, 0.5)).toEqual({ x: 10, y: 40 });
    expect(pointAlongRoute(route, 1)).toEqual({ x: 10, y: 90 });
  });
  it("routes delegation around an unrelated node", () => {
    const source = { id: "a", position: { x: 20, y: 100 }, body: { x: 10, y: 90, width: 20, height: 20 }, bounds: { x: 10, y: 90, width: 20, height: 20 } };
    const target = { id: "b", position: { x: 280, y: 100 }, body: { x: 270, y: 90, width: 20, height: 20 }, bounds: { x: 270, y: 90, width: 20, height: 20 } };
    const obstacle = { id: "other", position: { x: 150, y: 100 }, body: { x: 120, y: 70, width: 60, height: 60 }, bounds: { x: 120, y: 70, width: 60, height: 60 } };
    const route = routeDelegation({ id: "delegate", source, target, obstacles: [obstacle.bounds], viewport: { x: 0, y: 0, width: 300, height: 200 } });
    expect(route.points.length).toBeGreaterThan(2);
    expect(findUnrelatedNodeIntersections([route], [obstacle])).toEqual([]);
  });
  it("finds a clear delegation route through several alternating corridors", () => {
    const source = { id: "a", position: { x: 20, y: 150 }, body: { x: 10, y: 140, width: 20, height: 20 }, bounds: { x: 10, y: 140, width: 20, height: 20 } };
    const target = { id: "b", position: { x: 380, y: 150 }, body: { x: 370, y: 140, width: 20, height: 20 }, bounds: { x: 370, y: 140, width: 20, height: 20 } };
    const walls = [{ x: 90, y: 0, width: 20, height: 230 }, { x: 180, y: 70, width: 20, height: 230 }, { x: 270, y: 0, width: 20, height: 230 }];
    const route = routeDelegation({ id: "maze", source, target, obstacles: walls, viewport: { x: 0, y: 0, width: 400, height: 300 } });
    expect(route.unroutable).toBeUndefined();
    expect(route.points.length).toBeGreaterThan(6);
    expect(findUnrelatedNodeIntersections([route], walls.map((body, index) => ({ id: `wall${index}`, body, bounds: body, position: { x: body.x, y: body.y } })))).toEqual([]);
    expect(route.points.every(point => point.x >= 0 && point.x <= 400 && point.y >= 0 && point.y <= 300)).toBe(true);
  });
  it("reports a fully occluded endpoint without drawing a misleading route", () => {
    const source = { id: "a", position: { x: 20, y: 30 }, body: { x: 15, y: 25, width: 10, height: 10 }, bounds: { x: 15, y: 25, width: 10, height: 10 } };
    const target = { ...source, id: "b", position: { x: 180, y: 30 }, body: { x: 175, y: 25, width: 10, height: 10 } };
    const route = routeDelegation({ id: "hidden", source, target, obstacles: [{ x: 0, y: 0, width: 50, height: 60 }], viewport: { x: 0, y: 0, width: 200, height: 60 } });
    expect(route.unroutable).toBe(true);
    expect(route.points).toEqual([]);
  });
  it("checks labels separately from bodies and permits only shared edge endpoints", () => {
    const make = (id: string, from: { x: number; y: number }, to: { x: number; y: number }) => routedEdge({ id, source: "a", target: id, kind: "membership", projectId: "p", segments: [{ kind: "line", from, to }] });
    const edge = make("first", { x: 0, y: 40 }, { x: 100, y: 40 });
    const body = { x: 45, y: 0, width: 10, height: 10 };
    expect(findUnrelatedNodeIntersections([edge], [{ id: "labelled", position: { x: 50, y: 5 }, body, bounds: body, labelBounds: { x: 30, y: 35, width: 40, height: 15 } }])).toHaveLength(1);
    expect(findOwnershipCrossings([edge, make("shared", { x: 0, y: 40 }, { x: 100, y: 60 })])).toEqual([]);
    expect(findOwnershipCrossings([edge, make("cross", { x: 50, y: 0 }, { x: 50, y: 100 })])).toHaveLength(1);
  });
  it("does not flatten a collinear reversing cubic into its short endpoint chord", () => {
    const route = routedEdge({ id: "backtrack", source: "a", target: "b", kind: "membership", projectId: "p", segments: [
      { kind: "cubic", from: { x: 0, y: 0 }, control1: { x: 100, y: 0 }, control2: { x: -100, y: 0 }, to: { x: 10, y: 0 } },
    ] });
    expect(route.length).toBeGreaterThan(100);
    expect(route.points.length).toBeGreaterThan(2);
  });
});

function routePathMismatch(actual: readonly Point[] | null, expected: readonly Point[] | null): string | null {
  if (actual === null || expected === null) return actual === expected ? null : `one route is null (actual ${actual === null ? "null" : "path"}, expected ${expected === null ? "null" : "path"})`;
  if (actual.length !== expected.length) return `length ${actual.length} differs from ${expected.length}`;
  for (let index = 0; index < actual.length; index++) {
    if (!Object.is(actual[index]!.x, expected[index]!.x) || !Object.is(actual[index]!.y, expected[index]!.y)) {
      return `point ${index} is (${actual[index]!.x}, ${actual[index]!.y}) instead of (${expected[index]!.x}, ${expected[index]!.y})`;
    }
  }
  return null;
}

function referenceClear(path: readonly Point[], obstacles: readonly Rect[], viewport: Rect): string[] {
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

describe("corridor routing", () => {
  it("returns a clear direct route before enumerating viewport corridors", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: -50, y: 40 }, end = { x: 250, y: 160 };
    const direct = routeBetweenPoints(start, end, [], viewport)!;
    expect(direct).toEqual([start, end]);
    expect(direct[0]).toBe(start);
    expect(direct[1]).toBe(end);
    const distant = { x: 500, y: 500, width: 20, height: 20 };
    expect(routeBetweenPoints(start, end, [distant], viewport)).toEqual([start, end]);
  });

  it("preserves caller endpoint identity when the indexed solver returns a detour", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: 10, y: 50 }, end = { x: 90, y: 50 };
    const corridor = routeBetweenPoints(start, end, [{ x: 45, y: 40, width: 10, height: 20 }], viewport)!;
    expect(corridor.length).toBeGreaterThan(2);
    expect(corridor[0]).toBe(start);
    expect(corridor.at(-1)).toBe(end);
    const walls = [{ x: 90, y: 0, width: 20, height: 230 }, { x: 180, y: 70, width: 20, height: 230 }, { x: 270, y: 0, width: 20, height: 230 }];
    const fallbackStart = { x: 33, y: 150 }, fallbackEnd = { x: 367, y: 150 };
    const fallback = routeBetweenPoints(fallbackStart, fallbackEnd, walls, { x: 0, y: 0, width: 400, height: 300 })!;
    expect(fallback.length).toBeGreaterThan(4);
    expect(fallback[0]).toBe(fallbackStart);
    expect(fallback.at(-1)).toBe(fallbackEnd);
  });

  it("keeps the first shortest tie in baseline X-then-Y corridor order", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: 10, y: 10 }, end = { x: 90, y: 90 };
    const route = routeBetweenPoints(start, end, [{ x: 45, y: 45, width: 10, height: 10 }], viewport);
    expect(route).toEqual([start, { x: 10, y: 10 }, { x: 10, y: 90 }, end]);
  });

  it("keeps the complete visibility fallback when no axis-aligned corridor is usable", () => {
    const viewport = { x: 0, y: 0, width: 400, height: 300 };
    const start = { x: 33, y: 150 }, end = { x: 367, y: 150 };
    const walls = [{ x: 90, y: 0, width: 20, height: 230 }, { x: 180, y: 70, width: 20, height: 230 }, { x: 270, y: 0, width: 20, height: 230 }];
    const route = routeBetweenPoints(start, end, walls, viewport);
    expect(route).not.toBeNull();
    expect(route!.length).toBeGreaterThan(4);
    expect(referenceClear(route!, walls, viewport)).toEqual([]);
    expect(route).toEqual(referenceRouteBetweenPoints(start, end, walls, viewport));
  });

  it("returns no route when every corridor and complete-visibility path is blocked", () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 };
    const start = { x: 10, y: 10 }, end = { x: 90, y: 90 };
    const wall = { x: 40, y: -10, width: 20, height: 120 };
    expect(routeBetweenPoints(start, end, [wall], viewport)).toBeNull();
    expect(referenceRouteBetweenPoints(start, end, [wall], viewport)).toBeNull();
  });

  it("matches the frozen search for non-finite corridor inputs", () => {
    const viewport = { x: 0, y: 0, width: 200, height: 200 };
    const cases = [
      { start: { x: Number.NaN, y: 0 }, end: { x: 100, y: 100 }, obstacles: [], viewport },
      { start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, obstacles: [{ x: Number.NaN, y: 10, width: 20, height: 20 }], viewport },
      { start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, obstacles: [{ x: 10, y: 10, width: Number.POSITIVE_INFINITY, height: 20 }], viewport },
      { start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, obstacles: [], viewport: { x: Number.NaN, y: 0, width: 200, height: 200 } },
    ];
    for (const scenario of cases) {
      expect(routePathMismatch(
        routeBetweenPoints(scenario.start, scenario.end, scenario.obstacles, scenario.viewport),
        referenceRouteBetweenPoints(scenario.start, scenario.end, scenario.obstacles, scenario.viewport),
      )).toBeNull();
    }
  });

  it("matches the frozen corridor search across generated overlapping, degenerate and tied cases", () => {
    const random = seededRandom(0x0f1ce5);
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const failures: Array<{ case: number; reason: string; scenario: unknown }> = [];
    const compare = (index: number, start: Point, end: Point, obstacles: readonly Rect[], viewport: Rect): void => {
      const actual = routeBetweenPoints(start, end, obstacles, viewport);
      const expected = referenceRouteBetweenPoints(start, end, obstacles, viewport);
      const mismatch = routePathMismatch(actual, expected);
      const scenario = { start, end, obstacles, viewport };
      if (mismatch) failures.push({ case: index, reason: mismatch, scenario });
      if (!actual) return;
      const clear = referenceClear(actual, obstacles, viewport);
      if (clear.length) failures.push({ case: index, reason: clear.join("; "), scenario });
      if (!Object.is(actual[0]!.x, start.x) || !Object.is(actual[0]!.y, start.y) ||
        !Object.is(actual.at(-1)!.x, end.x) || !Object.is(actual.at(-1)!.y, end.y)) {
        failures.push({ case: index, reason: "route does not preserve its endpoint objects", scenario });
      }
    };
    const curated: Array<{ start: Point; end: Point; obstacles: Rect[]; viewport: Rect }> = [
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, viewport: { x: 0, y: 0, width: 100, height: 100 }, obstacles: [{ x: 45, y: 40, width: 10, height: 20 }] },
      { start: { x: 10, y: 10 }, end: { x: 90, y: 90 }, viewport: { x: 0, y: 0, width: 100, height: 100 }, obstacles: [{ x: 45, y: 45, width: 10, height: 10 }] },
      { start: { x: 10, y: 10 }, end: { x: 90, y: 90 }, viewport: { x: 0, y: 0, width: 100, height: 100 }, obstacles: [{ x: 30, y: 30, width: 40, height: 40 }] },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, viewport: { x: 0, y: 0, width: 100, height: 100 }, obstacles: [{ x: 50, y: 50, width: 0, height: 0 }] },
      { start: { x: 10, y: 50 }, end: { x: 90, y: 50 }, viewport: { x: 0, y: 0, width: 100, height: 100 }, obstacles: [{ x: 30, y: 30, width: 40, height: 10 }, { x: 30, y: 60, width: 40, height: 10 }] },
      { start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, viewport: { x: 0, y: 0, width: 100, height: 100 }, obstacles: [{ x: 20, y: 40, width: 10, height: 10 }, { x: 40, y: 20, width: 10, height: 10 }, { x: 60, y: 60, width: 10, height: 10 }] },
    ];
    curated.forEach((scenario, index) => compare(index, scenario.start, scenario.end, scenario.obstacles, scenario.viewport));
    for (let index = 0; index < 800; index++) {
      const viewport = { x: pick([0, -20, 10]), y: pick([0, -20, 10]), width: pick([0, 1, 60, 120, 400]) + random() * 50, height: pick([0, 1, 60, 120, 400]) + random() * 50 };
      const start = { x: viewport.x + random() * viewport.width - 20, y: viewport.y + random() * viewport.height - 20 };
      const end = { x: viewport.x + random() * viewport.width - 20, y: viewport.y + random() * viewport.height - 20 };
      const obstacles = Array.from({ length: Math.floor(random() * 6) }, () => ({
        x: viewport.x + random() * viewport.width, y: viewport.y + random() * viewport.height,
        width: pick([0, 1, 5, 20, 80, -10]) + random() * 40, height: pick([0, 1, 5, 20, 80, -10]) + random() * 40,
      }));
      compare(curated.length + index, start, end, obstacles, viewport);
    }
    expect(failures).toEqual([]);
  });
});
