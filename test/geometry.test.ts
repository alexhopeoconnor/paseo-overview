import { describe, expect, it } from "vitest";
import { boundaryPoint, centre, EPSILON, rectsOverlap, segmentIntersectsRect, segmentsCross, unionRects, type Point, type Rect } from "../client/geometry";
import { advanceElevation } from "../client/scene/elevation";
import { commitProjectTransform, DISPLAY_MOVEMENT_EPSILON, maximumCornerMovement, shouldCommitTransform, type ProjectTransform } from "../client/scene/presentation-transform";
import { referenceSegmentIntersectsRect, seededRandom } from "./helpers/routing-reference";

describe("graph geometry", () => {
  it("detects a line through an unrelated body even when neither endpoint is inside", () => {
    const rect = { x: 10, y: 10, width: 20, height: 20 };
    expect(segmentIntersectsRect({ x: 0, y: 20 }, { x: 50, y: 20 }, rect)).toBe(true);
    expect(segmentIntersectsRect({ x: 0, y: 9 }, { x: 50, y: 9 }, rect)).toBe(false);
  });
  it("distinguishes shared endpoints from crossing and overlapping segments", () => {
    expect(segmentsCross({ x: 0, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }, { x: 20, y: 0 })).toBe(true);
    expect(segmentsCross({ x: 0, y: 0 }, { x: 20, y: 20 }, { x: 20, y: 20 }, { x: 40, y: 0 })).toBe(false);
    expect(segmentsCross({ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 0 }, { x: 30, y: 0 })).toBe(true);
  });
  it("uses exact node boundaries and unions measured footprints", () => {
    expect(boundaryPoint({ x: -10, y: -5, width: 20, height: 10 }, { x: 100, y: 0 })).toEqual({ x: 10, y: 0 });
    expect(unionRects([{ x: -10, y: 0, width: 10, height: 20 }, { x: 5, y: -5, width: 5, height: 5 }])).toEqual({ x: -10, y: -5, width: 20, height: 25 });
    expect(rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
  });
});

describe("segment-rectangle differential", () => {
  it("rejects disjoint segments while keeping the EPSILON-shrunk clipping boundary", () => {
    const rect = { x: 10, y: 10, width: 20, height: 20 };
    expect(segmentIntersectsRect({ x: 0, y: 20 }, { x: 50, y: 20 }, rect)).toBe(true);
    expect(segmentIntersectsRect({ x: 0, y: 9 }, { x: 50, y: 9 }, rect)).toBe(false);
    expect(segmentIntersectsRect({ x: -100, y: 20 }, { x: -50, y: 20 }, rect)).toBe(false);
    expect(segmentIntersectsRect({ x: 100, y: 20 }, { x: 150, y: 20 }, rect)).toBe(false);
    expect(segmentIntersectsRect({ x: 20, y: -100 }, { x: 20, y: -50 }, rect)).toBe(false);
    expect(segmentIntersectsRect({ x: 20, y: 100 }, { x: 20, y: 150 }, rect)).toBe(false);
    expect(segmentIntersectsRect({ x: 100, y: 100 }, { x: 120, y: 120 }, rect)).toBe(false);
    const left = rect.x + EPSILON;
    expect(segmentIntersectsRect({ x: left, y: 0 }, { x: left, y: 40 }, rect)).toBe(true);
    expect(segmentIntersectsRect({ x: left - EPSILON / 10, y: 0 }, { x: left - EPSILON / 10, y: 40 }, rect)).toBe(false);
  });

  it("keeps a near-boundary baseline hit at ordinary magnitudes", () => {
    // The segment ends 1e-14 left of the shrunk rectangle, below the rounding
    // resolution of the 1500-wide clipping ratio. The baseline still reports a
    // hit, so the unshrunk bounds must leave the EPSILON cushion intact.
    const a = { x: -1500, y: 0 }, b = { x: 0, y: 0 };
    const rect = { x: -1e-6 + 1e-14, y: -1, width: 1, height: 2 };
    expect(referenceSegmentIntersectsRect(a, b, rect)).toBe(true);
    expect(segmentIntersectsRect(a, b, rect)).toBe(true);
  });

  it("keeps the baseline result at extreme finite magnitudes instead of geometrically rejecting it", () => {
    // The baseline's clipping ratios can round a far disjoint segment onto the
    // rectangle boundary, so the bounds fast path must not override it.
    const a = { x: 8.988465674311579e307, y: 8.988465674311579e307 };
    const b = { x: 9007199254740992, y: -4503599627370496 };
    const rect = { x: -1e15, y: 1e12, width: 1e15, height: 1e15 };
    expect(referenceSegmentIntersectsRect(a, b, rect)).toBe(true);
    expect(segmentIntersectsRect(a, b, rect)).toBe(true);
  });

  it("matches the frozen baseline on zero, reversed and non-finite rectangles", () => {
    const rectangles = [
      { x: 10, y: 10, width: 0, height: 20 },
      { x: 10, y: 10, width: 20, height: 0 },
      { x: 10, y: 10, width: 0, height: 0 },
      { x: 10, y: 10, width: -20, height: 20 },
      { x: 10, y: 10, width: 20, height: -20 },
      { x: Number.NaN, y: 10, width: 20, height: 20 },
      { x: 10, y: Number.POSITIVE_INFINITY, width: 20, height: 20 },
      { x: 10, y: 10, width: Number.POSITIVE_INFINITY, height: 20 },
      { x: 10, y: 10, width: 20, height: Number.NaN },
    ];
    const segments = [
      [{ x: 0, y: 20 }, { x: 40, y: 20 }],
      [{ x: 20, y: 0 }, { x: 20, y: 40 }],
      [{ x: 10, y: 10 }, { x: 30, y: 30 }],
      [{ x: Number.NaN, y: 0 }, { x: 20, y: 40 }],
      [{ x: 0, y: 0 }, { x: Number.POSITIVE_INFINITY, y: 20 }],
    ] as const;
    for (const rect of rectangles) for (const [a, b] of segments) {
      expect(segmentIntersectsRect(a, b, rect), JSON.stringify({ a, b, rect })).toBe(referenceSegmentIntersectsRect(a, b, rect));
    }
  });

  it("matches the frozen baseline across generated dense, near-EPS, large and degenerate inputs", () => {
    const failures: Array<{ a: Point; b: Point; rect: Rect; actual: boolean; expected: boolean }> = [];
    const check = (a: Point, b: Point, rect: Rect): void => {
      const actual = segmentIntersectsRect(a, b, rect);
      const expected = referenceSegmentIntersectsRect(a, b, rect);
      if (actual !== expected && failures.length < 12) failures.push({ a: { ...a }, b: { ...b }, rect: { ...rect }, actual, expected });
    };
    const random = seededRandom(0x5eed1234);
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

    for (let index = 0; index < 3000; index++) {
      check(
        { x: random() * 800 - 400, y: random() * 800 - 400 },
        { x: random() * 800 - 400, y: random() * 800 - 400 },
        { x: random() * 400 - 200, y: random() * 400 - 200, width: random() * 300, height: random() * 300 },
      );
    }
    // Near-parallel and collinear segments grazing every side of a fixed rectangle.
    const near = [-3, -2, -1, -0.5, 0, 0.5, 1, 2, 3].map(value => value * EPSILON / 2);
    const fixed = { x: 10, y: 10, width: 20, height: 20 };
    for (let index = 0; index < 1500; index++) {
      check(
        { x: pick([10, 20, 30]) + pick(near), y: pick([10, 20, 30]) + pick(near) },
        { x: pick([10, 20, 30]) + pick(near), y: pick([10, 20, 30]) + pick(near) },
        fixed,
      );
      const offset = pick(near);
      check({ x: 0, y: fixed.y + offset }, { x: 40, y: fixed.y + offset }, fixed);
      check({ x: fixed.x + offset, y: 0 }, { x: fixed.x + offset, y: 40 }, fixed);
    }
    // Large magnitudes exercise rounded EPSILON subtraction rather than only small integers.
    const large = [1e12, 1e15, 2 ** 52, 2 ** 53, Number.MAX_VALUE / 2, -1e15, -(2 ** 52)];
    for (let index = 0; index < 1000; index++) {
      check(
        { x: pick(large), y: pick(large) },
        { x: pick(large), y: pick(large) },
        { x: pick(large), y: pick(large), width: Math.abs(pick(large)), height: Math.abs(pick(large)) },
      );
    }
    // Layout-scale values exercise the bounds fast path across its full range,
    // including near-parallel segments and its upper boundary.
    const layoutLimit = 2 ** 24;
    for (let index = 0; index < 1000; index++) {
      const x = (random() * 2 - 1) * layoutLimit, y = (random() * 2 - 1) * layoutLimit;
      const rect = { x, y, width: random() * 2000, height: random() * 2000 };
      const a = { x: (random() * 2 - 1) * layoutLimit, y: (random() * 2 - 1) * layoutLimit };
      const b = { x: a.x + (random() - 0.5) * 1e-7, y: a.y + (random() - 0.5) * 1e-7 };
      check(a, b, rect);
      check(a, { x: b.x, y: a.y + (random() - 0.5) * 4000 }, rect);
    }
    // Zero, sub-EPS, reversed and subnormal dimensions stay degenerate.
    const dimensions = [0, -0, EPSILON, EPSILON * 2, EPSILON / 2, -EPSILON, 1e-12, -10, Number.MIN_VALUE];
    for (let index = 0; index < 1000; index++) {
      const rect = { x: pick([0, 10, -1e12, 1e12]), y: pick([0, 10, -1e12, 1e12]), width: pick(dimensions), height: pick(dimensions) };
      check({ x: rect.x - random() * 10, y: rect.y - random() * 10 }, { x: rect.x + rect.width + random() * 10, y: rect.y + rect.height + random() * 10 }, rect);
      const point = { x: pick([rect.x, rect.x + rect.width, rect.x + rect.width / 2, 0]), y: pick([rect.y, rect.y + rect.height, rect.y + rect.height / 2, 0]) };
      check(point, { ...point }, rect);
    }
    // Non-finite inputs retain the baseline's NaN comparison behaviour.
    const unusual = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_VALUE, -Number.MAX_VALUE, 0, -0, EPSILON, -EPSILON, 5e-324];
    for (let index = 0; index < 2000; index++) {
      check(
        { x: pick(unusual), y: pick(unusual) },
        { x: pick(unusual), y: pick(unusual) },
        { x: pick(unusual), y: pick(unusual), width: pick(unusual), height: pick(unusual) },
      );
    }
    expect(failures).toEqual([]);
  });
});

describe("focus elevation", () => {
  it("advances exponentially by elapsed seconds and settles exactly", () => {
    expect(advanceElevation(0, 1, 0.7)).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(advanceElevation(1, 0, 1.2)).toBeCloseTo(Math.exp(-1), 12);
    let split = advanceElevation(0, 1, 0.1);
    split = advanceElevation(split, 1, 0.2);
    expect(split).toBeCloseTo(advanceElevation(0, 1, 0.3), 12);
    expect(advanceElevation(0.4, 0.4, 1)).toBe(0.4);
    expect(advanceElevation(1, 0, 0)).toBe(1);
    expect(advanceElevation(0.999999, 1, 0.05)).toBe(1);
  });

  it("integrates response-rate changes without restarting or jumping phase", () => {
    const first = advanceElevation(0.25, 0.75, 0.3, 0.65);
    expect(advanceElevation(first, 0.75, 0, 1.6)).toBe(first);
    expect(advanceElevation(first, 0.75, 0.1, 1.6)).toBeGreaterThan(advanceElevation(first, 0.75, 0.1, 0.65));
  });
});

describe("displayed project transforms", () => {
  const at = (x: number, y: number, scale: number): ProjectTransform => ({ x, y, scale });
  const worldCentre = (bounds: Rect, transform: ProjectTransform): { x: number; y: number } => {
    const local = centre(bounds);
    return { x: transform.x + local.x * transform.scale, y: transform.y + local.y * transform.scale };
  };

  it("accumulates sub-threshold movement against the last displayed transform", () => {
    const bounds = { x: 0, y: 0, width: 120, height: 80 };
    let displayed: ProjectTransform = at(0, 0, 1);
    const commits: number[] = [];
    for (let step = 1; step <= 28; step++) {
      const next = commitProjectTransform(bounds, displayed, at(step * 0.03, 0, 1));
      if (next !== displayed) commits.push(step);
      displayed = next;
    }
    expect(commits).toEqual([7, 14, 21, 28]);
    expect(displayed.x).toBeCloseTo(0.84, 12);
  });

  it("commits exactly at the threshold and keeps a below-threshold transform unchanged", () => {
    const bounds = { x: 0, y: 0, width: 80, height: 40 };
    const displayed = at(0, 0, 1);
    const below = at(DISPLAY_MOVEMENT_EPSILON - 1e-9, 0, 1);
    const threshold = at(DISPLAY_MOVEMENT_EPSILON, 0, 1);
    expect(maximumCornerMovement(bounds, displayed, below)).toBeLessThan(DISPLAY_MOVEMENT_EPSILON);
    expect(shouldCommitTransform(bounds, displayed, below)).toBe(false);
    expect(commitProjectTransform(bounds, displayed, below)).toBe(displayed);
    expect(maximumCornerMovement(bounds, displayed, threshold)).toBe(DISPLAY_MOVEMENT_EPSILON);
    expect(shouldCommitTransform(bounds, displayed, threshold)).toBe(true);
    const committed = commitProjectTransform(bounds, displayed, threshold);
    expect(committed).not.toBe(displayed);
    expect(committed).toEqual(threshold);
  });

  it("uses far corners for a scale-only change on large bounds", () => {
    const bounds = { x: 0, y: 0, width: 4_000_000, height: 3_000_000 };
    const displayed = at(0, 0, 1);
    const desired = at(0, 0, 1.00000006);
    const centreMovement = Math.hypot(bounds.width / 2, bounds.height / 2) * (desired.scale - displayed.scale);
    expect(centreMovement).toBeLessThan(DISPLAY_MOVEMENT_EPSILON);
    expect(maximumCornerMovement(bounds, displayed, desired)).toBeCloseTo(0.3, 6);
    expect(shouldCommitTransform(bounds, displayed, desired)).toBe(true);
    expect(commitProjectTransform(bounds, displayed, desired)).not.toBe(displayed);
  });

  it("includes negative local bounds instead of assuming a local origin", () => {
    const bounds = { x: -200, y: -100, width: 300, height: 200 };
    const displayed = at(50, 50, 1);
    const desired = at(50, 50, 1.01);
    expect(maximumCornerMovement(bounds, displayed, desired)).toBeCloseTo(Math.hypot(2, 1), 9);
    expect(shouldCommitTransform(bounds, displayed, desired)).toBe(true);
    expect(commitProjectTransform(bounds, displayed, desired)).not.toBe(displayed);
  });

  it("commits a scale change that holds the project centre fixed", () => {
    const bounds = { x: -300, y: -100, width: 500, height: 300 };
    const displayed = at(200, 300, 1);
    const scale = 1.05;
    const local = centre(bounds);
    const desired = at(
      displayed.x + local.x * (displayed.scale - scale),
      displayed.y + local.y * (displayed.scale - scale),
      scale,
    );
    expect(worldCentre(bounds, desired).x).toBeCloseTo(worldCentre(bounds, displayed).x, 9);
    expect(worldCentre(bounds, desired).y).toBeCloseTo(worldCentre(bounds, displayed).y, 9);
    expect(maximumCornerMovement(bounds, displayed, desired)).toBeCloseTo(Math.hypot(250, 150) * (scale - displayed.scale), 9);
    expect(shouldCommitTransform(bounds, displayed, desired)).toBe(true);
    const committed = commitProjectTransform(bounds, displayed, desired);
    expect(committed).not.toBe(displayed);
    expect(committed.scale).toBe(scale);
    expect(worldCentre(bounds, committed).x).toBeCloseTo(worldCentre(bounds, displayed).x, 9);
    expect(worldCentre(bounds, committed).y).toBeCloseTo(worldCentre(bounds, displayed).y, 9);
  });

  it("forces an explicit final commit below the automatic threshold", () => {
    const bounds = { x: -40, y: -20, width: 80, height: 40 };
    const displayed = at(100, 100, 1);
    const desired = at(100.05, 100, 1);
    expect(shouldCommitTransform(bounds, displayed, desired)).toBe(false);
    expect(commitProjectTransform(bounds, displayed, desired)).toBe(displayed);
    expect(shouldCommitTransform(bounds, displayed, desired, true)).toBe(true);
    const committed = commitProjectTransform(bounds, displayed, desired, true);
    expect(committed).not.toBe(displayed);
    expect(committed).toEqual(desired);
    expect(commitProjectTransform(bounds, displayed, displayed, true)).not.toBe(displayed);
  });

  it("returns a detached snapshot and leaves all inputs untouched", () => {
    const bounds = { x: -20, y: -10, width: 40, height: 20 };
    const displayed = at(10, 20, 1);
    const desired = at(10.5, 20, 1.02);
    const before = { bounds: { ...bounds }, displayed: { ...displayed }, desired: { ...desired } };
    const committed = commitProjectTransform(bounds, displayed, desired);
    expect(committed).not.toBe(desired);
    expect(committed).toEqual(desired);
    expect(bounds).toEqual(before.bounds);
    expect(displayed).toEqual(before.displayed);
    expect(desired).toEqual(before.desired);
    desired.x = 999; desired.scale = 9;
    expect(committed.x).toBe(before.desired.x);
    expect(committed.scale).toBe(before.desired.scale);
    committed.y = -999;
    expect(desired.y).toBe(before.desired.y);
    const small = at(displayed.x + 0.01, displayed.y, displayed.scale);
    expect(commitProjectTransform(bounds, displayed, small)).toBe(displayed);
    expect(displayed).toEqual(before.displayed);
  });

  describe("non-finite inputs", () => {
    const bounds = { x: -10, y: -5, width: 20, height: 10 };
    const displayed = at(10, 20, 1);
    const desired = at(30, 40, 1.1);

    it("reports unmeasurable geometry as unbounded", () => {
      expect(maximumCornerMovement({ ...bounds, width: Number.NaN }, displayed, desired)).toBe(Number.POSITIVE_INFINITY);
      expect(maximumCornerMovement(bounds, at(Number.NaN, 20, 1), desired)).toBe(Number.POSITIVE_INFINITY);
      expect(maximumCornerMovement(bounds, displayed, at(30, 40, Number.POSITIVE_INFINITY))).toBe(Number.POSITIVE_INFINITY);
      expect(maximumCornerMovement({ ...bounds, x: Number.MAX_VALUE, width: Number.MAX_VALUE }, displayed, desired))
        .toBe(Number.POSITIVE_INFINITY);
    });

    it("never commits a non-finite desired transform, even when forced", () => {
      for (const invalid of [at(Number.NaN, 20, 1), at(10, Number.POSITIVE_INFINITY, 1), at(10, 20, Number.NEGATIVE_INFINITY)]) {
        expect(shouldCommitTransform(bounds, displayed, invalid, true)).toBe(false);
        expect(commitProjectTransform(bounds, displayed, invalid, true)).toBe(displayed);
      }
    });

    it("replaces an invalid displayed transform with finite desired state, never the origin", () => {
      const invalid = at(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
      expect(shouldCommitTransform(bounds, invalid, desired)).toBe(true);
      const committed = commitProjectTransform(bounds, invalid, desired);
      expect(committed).toEqual(desired);
      expect(committed).not.toBe(desired);
    });

    it("commits a finite desired transform once when bounds cannot bound movement", () => {
      const invalidBounds = { ...bounds, y: Number.POSITIVE_INFINITY };
      expect(shouldCommitTransform(invalidBounds, displayed, displayed)).toBe(false);
      expect(shouldCommitTransform(invalidBounds, displayed, desired)).toBe(true);
      const committed = commitProjectTransform(invalidBounds, displayed, desired);
      expect(committed).toEqual(desired);
      expect(shouldCommitTransform(invalidBounds, committed, desired)).toBe(false);
    });
  });
});
