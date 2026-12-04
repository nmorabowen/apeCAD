// The prototype's snap oracle (apeSection `web/src/areas/drawing/aids/geom.test.ts`, proto/app
// 70c0f72), ported verbatim BEFORE the code moved (apeSection TARGET.md "Oracles"; client API 5
// feature "osnap", ADR 0043 Errata 1, Proposed (prototype)). Only the TypeScript types are
// stripped; vitest's `expect` is the small shim below. Its construction-line, offset and
// dimension cases stay in apeSection until the feature "annotations" moves them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  alongCursor, findSnap, geometryOf, hoopSeats, intersections, orthoPoint, overrideOf,
  perpendicularFoot, polarSnap, resolvePoint, trackSnap,
} from "../../src/apeCAD/scratchpad/static/section/osnap.js";

function expect(actual) {
  const m = {
    toBe: (v) => assert.equal(actual, v),
    toEqual: (v) => assert.deepEqual(actual, v),
    toBeNull: () => assert.equal(actual, null),
    toHaveLength: (n) => assert.equal(actual?.length, n),
    toBeLessThan: (v) => assert.ok(actual < v, `${actual} < ${v}`),
    toBeCloseTo: (v, digits = 2) => assert.ok(Math.abs(actual - v) < 10 ** -digits / 2, `${actual} close to ${v} (${digits} digits)`),
  };
  m.not = { toBeNull: () => assert.notEqual(actual, null) };
  return m;
}

/** A 400 x 600 rectangle centred on the origin, a Ø20 bar at (-150, -250), and a construction
 * line y = -210 (40 mm cover from the bottom face, inside). */
const SCENE = {
  section_faces: [{ entity_id: 1, role: "concrete", boundary: { kind: "ring", ring_mm: [[-200, -300], [200, -300], [200, 300], [-200, 300]] } }],
  bars: [{ entity_id: 2, centre_mm: [-150, -250], diameter_mm: 20 }],
  circular_ties: [],
};
const geo = () => geometryOf(SCENE, [{ id: 1, through: [0, -210], angle: 0 }]);
const all = (...m) => new Set(m);
const near = (a, b, tol = 1e-6) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
  expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(tol + 1e-9);
};
const SCALE = 1; // 1 px per mm: a 10 px aperture is 10 mm

describe("object snap modes", () => {
  it("endpoint: a corner of the face", () => {
    const s = findSnap(geo(), [196, -297], SCALE, all("endpoint"));
    expect(s?.mode).toBe("endpoint");
    near(s.point, [200, -300]);
  });
  it("midpoint: the middle of an edge", () => {
    const s = findSnap(geo(), [3, 296], SCALE, all("midpoint"));
    expect(s?.mode).toBe("midpoint");
    near(s.point, [0, 300]);
  });
  it("center: hovering a bar's edge gives its centre", () => {
    const s = findSnap(geo(), [-150, -241], SCALE, all("center"));
    expect(s?.mode).toBe("center");
    near(s.point, [-150, -250]);
  });
  it("quadrant: a bar's top", () => {
    const s = findSnap(geo(), [-148, -238], SCALE, all("quadrant"));
    expect(s?.mode).toBe("quadrant");
    near(s.point, [-150, -240]);
  });
  it("intersection: a construction line with a face edge", () => {
    const s = findSnap(geo(), [-196, -207], SCALE, all("intersection"));
    expect(s?.mode).toBe("intersection");
    near(s.point, [-200, -210]);
  });
  it("intersection: two construction lines", () => {
    const g = geometryOf(null, [
      { id: 1, through: [0, 100], angle: 0 },
      { id: 2, through: [50, 0], angle: 90 },
    ]);
    const s = findSnap(g, [53, 104], SCALE, all("intersection"));
    near(s.point, [50, 100]);
  });
  it("perpendicular: from the previous point onto an edge", () => {
    const s = findSnap(geo(), [197, 40], SCALE, all("perpendicular"), [0, 50]);
    expect(s?.mode).toBe("perpendicular");
    near(s.point, [200, 50]);
  });
  it("perpendicular: needs a previous point", () => {
    expect(findSnap(geo(), [197, 40], SCALE, all("perpendicular"), null)).toBeNull();
  });
  it("nearest: the closest point of an edge", () => {
    const s = findSnap(geo(), [123, 304], SCALE, all("nearest"));
    expect(s?.mode).toBe("nearest");
    near(s.point, [123, 300]);
  });
  it("a point snap beats nearest, and nothing outside the aperture", () => {
    const s = findSnap(geo(), [198, -298], SCALE, all("endpoint", "nearest"));
    expect(s?.mode).toBe("endpoint");
    expect(findSnap(geo(), [0, 0], SCALE, all("endpoint", "midpoint", "nearest", "intersection"))).toBeNull();
  });
  it("the aperture is in pixels: zoomed out, it reaches farther", () => {
    expect(findSnap(geo(), [180, -280], 1, all("endpoint"))).toBeNull();
    expect(findSnap(geo(), [180, -280], 0.25, all("endpoint"))?.point).toEqual([200, -300]);
  });
  it("typed overrides", () => {
    expect(overrideOf("end")).toBe("endpoint");
    expect(overrideOf("MID")).toBe("midpoint");
    expect(overrideOf("cen")).toBe("center");
    expect(overrideOf("INT")).toBe("intersection");
    expect(overrideOf("per")).toBe("perpendicular");
    expect(overrideOf("NEA")).toBe("nearest");
    expect(overrideOf("qua")).toBe("quadrant");
    expect(overrideOf("Intersection")).toBe("intersection");
    expect(overrideOf("40")).toBeNull();
    expect(overrideOf("c")).toBeNull();
  });
});

describe("intersections and perpendiculars", () => {
  it("segments meet within their ends only", () => {
    expect(intersections({ seg: { a: [0, 0], b: [10, 10] } }, { seg: { a: [0, 10], b: [10, 0] } })).toEqual([[5, 5]]);
    expect(intersections({ seg: { a: [0, 0], b: [1, 1] } }, { seg: { a: [0, 10], b: [10, 0] } })).toEqual([]);
  });
  it("a line meets a circle twice, a parallel never", () => {
    const pts = intersections({ line: { p: [0, 0], d: [1, 0] } }, { circle: { c: [0, 0], r: 5 } });
    expect(pts.map((p) => Math.round(p[0]))).toEqual([-5, 5]);
    expect(intersections({ line: { p: [0, 0], d: [1, 0] } }, { line: { p: [0, 3], d: [1, 0] } })).toEqual([]);
  });
  it("two circles", () => {
    const pts = intersections({ circle: { c: [0, 0], r: 5 } }, { circle: { c: [6, 0], r: 5 } });
    expect(pts).toHaveLength(2);
    near(pts[0], [3, 4]);
  });
  it("perpendicular foot on a segment, a line and a circle", () => {
    near(perpendicularFoot([5, 5], { seg: { a: [0, 0], b: [10, 0] } }, [5, 0]), [5, 0]);
    expect(perpendicularFoot([20, 5], { seg: { a: [0, 0], b: [10, 0] } }, [10, 0])).toBeNull();
    near(perpendicularFoot([3, 7], { line: { p: [0, 0], d: [0, 1] } }, [0, 7]), [0, 7]);
    near(perpendicularFoot([10, 0], { circle: { c: [0, 0], r: 5 } }, [5, 1]), [5, 0]);
  });
});

describe("ortho, polar and tracking", () => {
  it("ortho keeps the nearer axis", () => {
    expect(orthoPoint([0, 0], [100, 20])).toEqual([100, 0]);
    expect(orthoPoint([0, 0], [10, -80])).toEqual([0, -80]);
  });
  it("polar at 45°: the cursor near the ray lands on it, with its distance", () => {
    const p = polarSnap([0, 0], [180, 175], 45, 1);
    expect(p?.angle).toBe(45);
    near(p.point, [177.5, 177.5]);
    expect(p.dist).toBeCloseTo(177.5 * Math.SQRT2, 6);
    expect(polarSnap([0, 0], [180, 120], 45, 1)).toBeNull();
  });
  it("a typed distance goes along the polar ray", () => {
    const p = polarSnap([0, 0], [180, 175], 45, 1);
    near(alongCursor([0, 0], p.point, 250), [250 / Math.SQRT2, 250 / Math.SQRT2]);
  });
  it("tracking: aligned horizontally with an acquired bar centre", () => {
    const t = trackSnap([60, -247], [[-150, -250]], [0, 90], 1);
    near(t.point, [60, -250]);
    expect(t.guides).toEqual([{ from: [-150, -250], angle: 0 }]);
  });
  it("tracking: the intersection of two alignment lines", () => {
    const t = trackSnap([96, 103], [[100, 0], [0, 100]], [0, 90], 1);
    near(t.point, [100, 100]);
    expect(t.guides).toHaveLength(2);
  });
  it("tracking with polar from the previous point", () => {
    const t = trackSnap([103, 98], [[100, -300]], [0, 90], 1, { from: [0, 0], inc: 45 });
    near(t.point, [100, 100]);
  });
});

describe("resolvePoint: AutoCAD's order", () => {
  const base = (over) => ({
    cursor: [0, 0],
    scale: SCALE,
    geo: geo(),
    osnap: true,
    modes: all("endpoint", "midpoint", "intersection"),
    override: null,
    from: null,
    grid: null,
    ortho: false,
    polar: null,
    track: null,
    ...over,
  });
  it("osnap first, then grid", () => {
    expect(resolvePoint(base({ cursor: [197, 298] })).snap?.mode).toBe("endpoint");
    expect(resolvePoint(base({ cursor: [26, 31], grid: 50 })).point).toEqual([50, 50]);
  });
  it("F3 off: no object snap", () => {
    const r = resolvePoint(base({ cursor: [197, 298], osnap: false }));
    expect(r.snap).toBeNull();
    expect(r.point).toEqual([197, 298]);
  });
  it("an override snaps with F3 off, and refuses when it finds nothing", () => {
    const r = resolvePoint(base({ cursor: [-197, -208], osnap: false, override: "intersection" }));
    expect(r.snap?.mode).toBe("intersection");
    expect(resolvePoint(base({ cursor: [0, 0], override: "center" })).rejected).toBe("center");
  });
  it("polar wins over the grid, ortho applies otherwise", () => {
    const polar = resolvePoint(base({ cursor: [101, 99], from: [0, 0], polar: 45, grid: 50, osnap: false }));
    expect(polar.polar?.angle).toBe(45);
    const ortho = resolvePoint(base({ cursor: [101, 20], from: [0, 0], ortho: true, osnap: false }));
    expect(ortho.point).toEqual([101, 0]);
  });
  it("tracking aligns with an acquired point", () => {
    const r = resolvePoint(base({ cursor: [60, -247], osnap: false, track: [[-150, -250]] }));
    near(r.point, [60, -250]);
    expect(r.guides).toHaveLength(1);
  });
});

describe("hoop seats (a bar placed tangent inside a hoop)", () => {
  // rect_column's hoop: Ø12 through the corner bars Ø20 at (±188, ±188).
  const hoop = { tie: 12, corners: [[-188, -188], [188, -188], [188, 188], [-188, 188]].map(([x, y]) => ({ c: [x, y], r: 10 })) };
  it("a bar of the corner bar's size sits where the corner bar is", () => {
    expect(hoopSeats(hoop, 10).corners[0]).toEqual([-188, -188]);
  });
  it("a smaller bar sits in the bend, along the outward bisector, tangent to the bend's inner face", () => {
    const [x, y] = hoopSeats(hoop, 8).corners[0];
    // 2 mm from the corner bar's centre toward the corner: (10 - 8) / √2 on each axis.
    expect(x).toBeCloseTo(-188 - 2 / Math.SQRT2, 9);
    expect(y).toBeCloseTo(-188 - 2 / Math.SQRT2, 9);
    // Its surface touches the bend's inner face (radius 10 about the corner bar's centre).
    expect(Math.hypot(x + 188, y + 188) + 8).toBeCloseTo(10, 9);
  });
  it("along a leg: the leg's centreline less hoop Ø/2 and bar Ø/2", () => {
    const leg = hoopSeats(hoop, 8).legs[0]; // the bottom leg, centreline at y = -188 - 10 - 6
    expect(leg.a[1]).toBeCloseTo(-188 - 10 - 6 + 6 + 8, 9);
    expect(leg.b[1]).toBeCloseTo(-190, 9);
  });
  it("the snap offers them only while a bar is being placed", () => {
    const geo = { segs: [], circles: [], lines: [], ends: [], hoops: [hoop] };
    const modes = new Set(["hoopcorner", "hoopleg"]);
    expect(findSnap(geo, [-190, -190], 1, modes, null, 10, null)).toBeNull();
    expect(findSnap(geo, [-190, -190], 1, modes, null, 10, 8)?.mode).toBe("hoopcorner");
    const leg = findSnap(geo, [50, -183], 1, modes, null, 10, 8);
    expect(leg?.mode).toBe("hoopleg");
    expect(leg?.point[0]).toBeCloseTo(50, 9);
    expect(leg?.point[1]).toBeCloseTo(-190, 9);
    expect(overrideOf("HCO")).toBe("hoopcorner");
    expect(overrideOf("hle")).toBe("hoopleg");
  });
  it("reads a hoop's corners from the scene (its bars, counter-clockwise)", () => {
    const bar = (id, x, y) => ({ entity_id: id, centre_mm: [x, y], diameter_mm: 20 });
    const geo = geometryOf({ bars: [bar(1, -188, -188), bar(2, 188, -188), bar(3, 188, 188), bar(4, -188, 188)], hoops: [{ entity_id: 9, bar_ids: [4, 3, 2, 1], diameter_mm: 12 }] });
    expect(geo.hoops?.[0]?.corners.map((c) => c.c)).toEqual([[-188, -188], [188, -188], [188, 188], [-188, 188]]);
  });
});
