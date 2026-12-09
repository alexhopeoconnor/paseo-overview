import { full } from "../acceptance/fixture";
import { rectsOverlap, type Point, type Rect } from "../client/geometry";
import { StableLayout, type PositionedNode, type ProjectLayout } from "../client/layout";
import { cacheMovingDelegation, planDepthDelegations, sweptStubIntersectsRect, updateMovingDelegation } from "../client/scene/delegation";
import { depthTransform, projectDepthRanges, transformRouteNode } from "../client/scene/depth";
import { describe, expect, it } from "vitest";
import { findOwnershipCrossings, findUnrelatedNodeIntersections, pointAlongRoute, routeBetweenPoints, routeDelegation, routeOwnership, routedEdge, type RouteNode } from "../client/routing";
import { referencePathLength, referencePointInRect, referenceRouteBetweenPoints, referenceSegmentIntersectsRect, seededRandom } from "./helpers/routing-reference";

describe("routed graph edges", () => {
  it("uses direct capsule-to-agent connections without the old radial hooks", () => {
    const workspace = { id: "workspace", position: { x: 0, y: 0 }, body: { x: -74, y: -23, width: 148, height: 46 }, bounds: { x: -78, y: -27, width: 156, height: 54 } };
    for (const position of [{ x: -82, y: -95 }, { x: -94, y: 86 }, { x: 145, y: 35 }]) {
      const agent = { id: "agent", position, body: { x: position.x - 16, y: position.y - 16, width: 32, height: 32 }, bounds: { x: position.x - 20, y: position.y - 20, width: 40, height: 40 } };
      const route = routeOwnership(workspace, agent, "p", { nodes: [workspace, agent] });
      expect(route.segments).toHaveLength(1);
      expect(route.segments[0]!.kind).toBe("line");
      expect(route.points).toHaveLength(2);
    }
  });
  it("uses a shallow, bounded detour only when the direct ownership route is obstructed", () => {
    const node = (id: string, x: number, y: number, size = 20) => ({ id, position: { x, y }, body: { x: x - size / 2, y: y - size / 2, width: size, height: size }, bounds: { x: x - size / 2, y: y - size / 2, width: size, height: size } });
    const source = node("source", 0, 0), target = node("target", 180, 0), obstacle = node("obstacle", 90, 0, 10);
    const route = routeOwnership(source, target, "p", { nodes: [source, target, obstacle], clearance: 3 });
    expect(route.segments.some(segment => segment.kind === "cubic")).toBe(true);
    expect(findUnrelatedNodeIntersections([route], [obstacle], 2)).toEqual([]);
    expect(route.length).toBeLessThan(180);
    expect(Math.max(...route.points.map(point => Math.abs(point.y)))).toBeLessThan(20);
    expect(route.points.every((point, index) => index === 0 || point.x >= route.points[index - 1]!.x)).toBe(true);
  });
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

function node(id: string, x: number, y: number, size = 24): PositionedNode {
  return { id, projectId: id, workspaceId: null, label: id, kind: "agent", position: { x, y },
    body: { x: x - size / 2, y: y - size / 2, width: size, height: size },
    bounds: { x: x - size / 2 - 2, y: y - size / 2 - 2, width: size + 4, height: size + 4 } };
}
function project(id: string, x: number, nodes = [node(id, 40, 70)]): ProjectLayout {
  return { id, name: id, background: false, position: { x, y: 40 }, scale: 1, bounds: { x: 0, y: 0, width: 120, height: 140 },
    radius: 150, nodes: nodes.map(node => ({ ...node, projectId: id })), parents: new Map(), edges: [], agentIds: [], workspaceIds: [] };
}
function displayedBounds(project: ProjectLayout, multiplier: number): Rect {
  const transform = depthTransform(project, multiplier);
  return { x: transform.x + project.bounds.x * transform.scale, y: transform.y + project.bounds.y * transform.scale,
    width: project.bounds.width * transform.scale, height: project.bounds.height * transform.scale };
}

describe("delegation depth envelopes", () => {
  it("retains a cached spine while independent endpoint projects and an obstacle move", () => {
    const projects = [project("a", 30), project("obstacle", 220), project("b", 420)];
    const plan = planDepthDelegations(projects, [{ id: "ab", source: "a", target: "b", kind: "delegation" }], new Map(), { x: 8, y: 8, width: 600, height: 300 });
    expect(plan.routes.size).toBe(1);
    const cached = plan.routes.get("ab")!;
    const spine = cached.route.points.slice(1, -1).map(point => ({ ...point }));
    for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) for (let obstacle = 0; obstacle <= 4; obstacle++) {
      const progress = [a, obstacle, b];
      const nodes = projects.map((item, index) => {
        const range = plan.ranges.get(item.id)!;
        return transformRouteNode(item.nodes[0]!, depthTransform(item, range.min + (range.max - range.min) * progress[index]! / 4));
      });
      updateMovingDelegation(cached, nodes[0]!, nodes[2]!);
      expect(cached.route.points.slice(1, -1)).toEqual(spine);
      expect(findUnrelatedNodeIntersections([cached.route], nodes)).toEqual([]);
      expect(cached.route.points[0]!.x).toBeGreaterThan(nodes[0]!.body.x + nodes[0]!.body.width);
      expect(cached.route.points.at(-1)!.x).toBeLessThan(nodes[2]!.body.x);
    }
  });

  it("checks a stub's swept interior, not just its two extreme segments", () => {
    expect(sweptStubIntersectsRect({ x: 0, y: 0 }, { x: 100, y: -50 }, { x: 100, y: 50 }, { x: 70, y: -2, width: 4, height: 4 })).toBe(true);
    expect(sweptStubIntersectsRect({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 0 }, { x: 70, y: 10, width: 4, height: 4 })).toBe(false);
  });

  it("locally neutralises a crowded corridor while a distant project keeps its ideal range", () => {
    const nodes = [node("a", 50, 50, 20), node("b", 160, 160, 20),
      node("left", 25, 50, 10), node("right", 75, 50, 10), node("top", 50, 25, 10), node("bottom", 50, 75, 10)];
    const crowded = { ...project("crowded", 0, nodes), position: { x: 0, y: 0 }, bounds: { x: 0, y: 0, width: 200, height: 200 } };
    const distant = project("distant", 600);
    const viewport = { x: 8, y: 8, width: 800, height: 400 };
    const plan = planDepthDelegations([crowded, distant],
      [{ id: "ab", source: "a", target: "b", kind: "delegation" }], new Map(), viewport);
    const ideal = projectDepthRanges([crowded, distant], viewport);
    expect(plan.ranges.get("crowded")).toEqual({ min: 1, max: 1 });
    expect(plan.ranges.get("distant")).toEqual(ideal.get("distant"));
    expect(plan.fraction).toBe(0);
    const route = plan.routes.get("ab")?.route;
    expect(route?.points.length).toBeGreaterThan(1);
    expect(plan.routes.get("ab")?.sourceSide).toBeUndefined();
    expect(plan.routes.get("ab")?.targetSide).toBeUndefined();
  });

  it("plans only delegation relationships and never duplicates ownership routes", () => {
    const projects = [project("a", 30), project("b", 420)];
    const viewport = { x: 8, y: 8, width: 600, height: 300 };
    const plan = planDepthDelegations(projects, [
      { id: "member", source: "a", target: "b", kind: "membership" as const },
      { id: "delegate", source: "a", target: "b", kind: "delegation" as const },
    ], new Map(), viewport);
    expect([...plan.routes.keys()]).toEqual(["delegate"]);
    expect([...plan.ranges.keys()]).toEqual(["a", "b"]);
    expect(plan.routes.get("delegate")!.route.kind).toBe("delegation");
  });

  it("reuses only static routes from matching endpoint geometry and viewport", () => {
    const engine = new StableLayout();
    const wide = { x: 8, y: 8, width: 1500, height: 1148 };
    const narrow = { x: 100, y: 80, width: 920, height: 740 };
    let previous: ReturnType<typeof engine.update> | undefined;
    for (const viewport of [wide, narrow, wide]) {
      const current = engine.update(full, 1516, 1164, null, { delegationViewport: viewport });
      const unchanged = engine.update({ ...full, events: [] }, 1516, 1164, null, { delegationViewport: { ...viewport } });
      expect(unchanged.delegationEdges).toBe(current.delegationEdges);
      if (previous) expect(current.delegationEdges).not.toBe(previous.delegationEdges);
      const recomputed = planDepthDelegations(current.projects, full.edges, current.memberToDisplay, viewport);
      const reused = planDepthDelegations(current.projects, full.edges, current.memberToDisplay, viewport, current.delegationEdges);
      expect(reused).toEqual(recomputed);
      previous = current;
    }
  });

  it("keeps every routable relationship inside the viewport in the seven-project fixture", () => {
    const layout = new StableLayout().update(full, 1516, 1164);
    const viewport = { x: 8, y: 8, width: 1500, height: 1148 };
    const plan = planDepthDelegations(layout.projects, full.edges, layout.memberToDisplay, viewport);
    expect(plan.routes.size).toBe(layout.delegationEdges.filter(edge => edge.points.length > 0).length);
    expect(plan.fraction).toBeGreaterThanOrEqual(0);
    expect(plan.fraction).toBeLessThanOrEqual(1);
    for (const item of layout.projects) {
      const range = plan.ranges.get(item.id)!;
      expect(range.min).toBeLessThanOrEqual(1);
      expect(range.max).toBeGreaterThanOrEqual(1);
      for (const multiplier of [range.min, 1, range.max]) {
        const transform = depthTransform(item, multiplier);
        expect(transform.x + item.bounds.x * transform.scale).toBeGreaterThanOrEqual(viewport.x - 1e-6);
        expect(transform.y + item.bounds.y * transform.scale).toBeGreaterThanOrEqual(viewport.y - 1e-6);
        expect(transform.x + (item.bounds.x + item.bounds.width) * transform.scale)
          .toBeLessThanOrEqual(viewport.x + viewport.width + 1e-6);
        expect(transform.y + (item.bounds.y + item.bounds.height) * transform.scale)
          .toBeLessThanOrEqual(viewport.y + viewport.height + 1e-6);
      }
    }
    for (let first = 0; first < layout.projects.length; first++) for (let second = first + 1; second < layout.projects.length; second++) {
      const a = layout.projects[first]!, b = layout.projects[second]!;
      const aRange = plan.ranges.get(a.id)!, bRange = plan.ranges.get(b.id)!;
      expect(rectsOverlap(displayedBounds(a, aRange.max), displayedBounds(b, bRange.max), 8)).toBe(false);
      expect(rectsOverlap(displayedBounds(a, aRange.min), displayedBounds(b, bRange.min), 8)).toBe(false);
    }
    for (const [id, cached] of plan.routes) {
      expect(plan.routes.has(id)).toBe(true);
      expect(cached.route.points.length).toBeGreaterThan(1);
    }
    const repeat = planDepthDelegations([...layout.projects].reverse(), [...full.edges].reverse(), layout.memberToDisplay, viewport);
    expect([...plan.ranges.entries()]).toEqual([...repeat.ranges.entries()]);
    expect([...plan.routes.keys()].sort()).toEqual([...repeat.routes.keys()].sort());
    for (const [id, cached] of plan.routes) expect(repeat.routes.get(id)!.route.points).toEqual(cached.route.points);
  });

  it("moves only the updated route's endpoints while each cached spine stays independently owned", () => {
    const viewport = { x: 0, y: 0, width: 520, height: 320 };
    const make = (id: string, x: number, y: number): RouteNode => ({ id, position: { x, y },
      body: { x: x - 12, y: y - 12, width: 24, height: 24 }, bounds: { x: x - 14, y: y - 14, width: 28, height: 28 } });
    const moving = (routeNode: RouteNode) => ({ min: routeNode, max: routeNode });
    const source = make("source", 40, 160), targetB = make("target-b", 470, 110), targetC = make("target-c", 470, 220);
    const nodes = () => new Map([["source", moving(source)], ["target-b", moving(targetB)], ["target-c", moving(targetC)]]);
    const b = cacheMovingDelegation({ id: "ab", source: "source", target: "target-b" }, nodes(), viewport);
    const c = cacheMovingDelegation({ id: "ac", source: "source", target: "target-c" }, nodes(), viewport);
    expect(b).toBeDefined(); expect(c).toBeDefined();
    expect(b!.sourceSide).toBeDefined(); expect(b!.targetSide).toBeDefined();
    expect(c!.sourceSide).toBeDefined(); expect(c!.targetSide).toBeDefined();
    const interior = b!.route.points.slice(1, -1);
    const cPoints = c!.route.points.map(point => ({ ...point }));
    expect(b!.route.points).not.toBe(c!.route.points);
    const movedSource = make("source", 40, 120), movedB = make("target-b", 470, 80);
    updateMovingDelegation(b!, movedSource, movedB);
    const attachment = (body: Rect, side: "left" | "right" | "top" | "bottom"): Point => {
      if (side === "left") return { x: body.x - 3, y: body.y + body.height / 2 };
      if (side === "right") return { x: body.x + body.width + 3, y: body.y + body.height / 2 };
      if (side === "top") return { x: body.x + body.width / 2, y: body.y - 3 };
      return { x: body.x + body.width / 2, y: body.y + body.height + 3 };
    };
    expect(b!.route.points[0]).toEqual(attachment(movedSource.body, b!.sourceSide!));
    expect(b!.route.points.at(-1)).toEqual(attachment(movedB.body, b!.targetSide!));
    expect(b!.route.points.slice(1, -1).every((point, index) => point === interior[index])).toBe(true);
    expect(c!.route.points).toEqual(cPoints);
    expect(b!.route.length).toBeCloseTo(referencePathLength(b!.route.points), 12);
    expect(c!.route.length).toBeCloseTo(referencePathLength(cPoints), 12);
  });
});
