// Annotations, pure (client API 5 feature "annotations"; ADR 0043 Errata 3 and ADR 0044,
// Proposed (prototype)): the Construction layer's construction lines and dimensions as the
// scene gives them (`construction_lines`, `dimensions`, present only when the document holds
// some), their drawing geometry, the shapes a pick and a box test, the snap geometry, the ops
// the commands send, and the words and values a person reads. No DOM, no module-scope state.
// The same rules as `apeCAD/annotations.py` and `render/construction.py` (the oracle there).

import { lengthText } from "./input-parse.js";

const list = (scene, key) => (scene && Array.isArray(scene[key]) ? scene[key] : []);
const xy = (p) => (Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])) ? [Number(p[0]), Number(p[1])] : null);
const idOf = (o) => Number(o?.entity_id ?? o?.id);

export const ANNOTATION_KEYS = Object.freeze(["construction_lines", "dimensions"]);
export const DIM_KINDS = Object.freeze(["linear", "aligned", "radius", "diameter"]);

// The scene without its annotations: what picks, snaps and paint see with the layer hidden.
export function withoutAnnotations(scene) {
  if (!scene || !ANNOTATION_KEYS.some((k) => Object.hasOwn(scene, k))) return scene;
  const out = { ...scene };
  for (const k of ANNOTATION_KEYS) delete out[k];
  return out;
}

export const foldDeg = (a) => {
  const f = ((a % 180) + 180) % 180;
  return Math.abs(f - 180) < 1e-9 || Math.abs(f) < 1e-12 ? 0 : f;
};
export const dirOf = (deg) => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];

// The construction lines `{id, through, angle, d}` and dimensions `{id, kind, axis, a, b, at, value}`.
export const xlinesOf = (scene) => list(scene, "construction_lines").map((l) => ({ id: idOf(l), through: xy(l.through_mm), angle: Number(l.angle_deg) })).filter((l) => l.through && Number.isFinite(l.angle)).map((l) => ({ ...l, d: dirOf(l.angle) }));
export const dimsOf = (scene) => list(scene, "dimensions").map((d) => ({ id: idOf(d), kind: String(d.kind), axis: d.axis ?? null, a: xy(d.a_mm), b: xy(d.b_mm), at: xy(d.at_mm), value: Number(d.value_mm) })).filter((d) => d.a && d.b && d.at);

// AutoCAD's DIMLINEAR rule (`annotations.py::linear_axis`): above or below the ends, x; beside, y.
export function linearAxis(a, b, at) {
  const outX = Math.max(Math.min(a[0], b[0]) - at[0], at[0] - Math.max(a[0], b[0]), 0);
  const outY = Math.max(Math.min(a[1], b[1]) - at[1], at[1] - Math.max(a[1], b[1]), 0);
  if (outX === 0 && outY === 0) return Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? "x" : "y";
  return outY >= outX ? "x" : "y";
}

export function measure(kind, a, b, axis) {
  if (kind === "linear") return axis === "y" ? Math.abs(b[1] - a[1]) : Math.abs(b[0] - a[0]);
  const r = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return kind === "diameter" ? 2 * r : r;
}

// A dimension's drawing, world mm: `ext` extension lines [[from, to]], `line` the dimension line
// (or leader) [p, q], `arrows` [[tip, toward]], `text` {at, angle (deg, readable)} and `word`.
export function dimGeometry(d) {
  const { a, b, at } = d;
  if (d.kind === "radius" || d.kind === "diameter") {
    const far = d.kind === "diameter" ? [2 * a[0] - b[0], 2 * a[1] - b[1]] : a;
    const arrows = [[b, far], ...(d.kind === "diameter" ? [[far, b]] : [])];
    return { ext: [], line: [far, b], leader: [b, at], arrows, text: { at, angle: 0 } };
  }
  let p, q;
  const axis = d.kind === "linear" ? d.axis ?? linearAxis(a, b, at) : null;
  if (axis === "y") { p = [at[0], a[1]]; q = [at[0], b[1]]; }
  else if (axis === "x") { p = [a[0], at[1]]; q = [b[0], at[1]]; }
  else {
    const u = [b[0] - a[0], b[1] - a[1]], n = Math.hypot(u[0], u[1]) || 1, nn = [-u[1] / n, u[0] / n];
    const s = (at[0] - a[0]) * nn[0] + (at[1] - a[1]) * nn[1];
    p = [a[0] + nn[0] * s, a[1] + nn[1] * s]; q = [b[0] + nn[0] * s, b[1] + nn[1] * s];
  }
  let angle = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;
  if (angle > 90) angle -= 180; else if (angle <= -90) angle += 180;
  return { ext: [[a, p], [b, q]], line: [p, q], leader: null, arrows: [[p, q], [q, p]], text: { at: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], angle } };
}

// The text a dimension shows, in the client's length unit: `400 mm`, `R 250 mm`, `Ø 20 mm`.
export function dimText(d, unit = "mm") {
  const v = Number.isFinite(d.value) ? d.value : measure(d.kind, d.a, d.b, d.axis);
  const word = d.kind === "radius" ? "R " : d.kind === "diameter" ? "Ø " : "";
  return `${word}${lengthText(v, unit)} ${unit}`;
}

// Selection shapes (`selection.js` picks them): a construction line is an infinite `line`, a
// dimension its `segs` (extension lines, the dimension line, a leader).
export function annotationShapes(scene) {
  const out = [];
  for (const l of xlinesOf(scene)) out.push({ ref: { id: l.id, kind: "xline" }, layer: "xline", line: { p: l.through, d: l.d } });
  for (const d of dimsOf(scene)) {
    const g = dimGeometry(d);
    out.push({ ref: { id: d.id, kind: "dimension" }, layer: "dimension", segs: [...g.ext, g.line, ...(g.leader ? [g.leader] : [])] });
  }
  return out;
}

// The snap geometry the layer adds (`osnap.js::geometryOf`): construction lines `{through,
// angle, id}`, and each dimension's lines as segments with their ends.
export const snapLines = (scene) => xlinesOf(scene).map((l) => ({ id: l.id, through: l.through, angle: l.angle }));
export function snapSegments(scene) {
  return dimsOf(scene).flatMap((d) => {
    const g = dimGeometry(d), ref = { kind: "dimension", id: d.id };
    return [g.line, ...(g.leader ? [g.leader] : [])].map(([a, b]) => ({ a, b, ref }));
  });
}

// --- what a command picks -----------------------------------------------------------------------

const distToSeg = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 <= 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};
const ringPts = (r) => (Array.isArray(r) ? r.map(xy).filter((p) => p !== null) : []);

// The straight thing nearest `p` within `tol` mm that OFFSET takes: a construction line
// `{lineId, through, angle}` or a face's edge `{edge: [a, b], through, angle}`; else null.
export function lineToOffset(scene, p, tol) {
  let best = null, bestD = tol;
  for (const l of xlinesOf(scene)) {
    const d = Math.abs((p[0] - l.through[0]) * -l.d[1] + (p[1] - l.through[1]) * l.d[0]);
    if (d <= bestD) { bestD = d; best = { lineId: l.id, through: l.through, angle: l.angle }; }
  }
  const rings = [
    ...list(scene, "section_faces").flatMap((f) => [f.boundary, ...(Array.isArray(f.holes) ? f.holes : [])]).filter((o) => o?.kind === "ring").map((o) => ringPts(o.ring_mm)),
    ...list(scene, "concrete_faces").map((f) => ringPts(f.outer_mm ?? f.ring_mm)),
  ];
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], d = distToSeg(p, a, b);
      if (d < bestD && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) { bestD = d; best = { edge: [a, b], through: a, angle: foldDeg((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) }; }
    }
  }
  return best;
}

// The circle nearest `p` within `tol` mm (DIMRADIUS, DIMDIAMETER, MEASUREGEOM Radius): a bar
// (anchored), a spiral or circular hoop, or a circular face. `{centre, radius, anchorId, what}`.
export function circleAt(scene, p, tol) {
  let best = null, bestD = tol;
  const offer = (c, r, anchorId, what) => {
    if (!c || !(r > 0)) return;
    const d = Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1]) - r);
    const inside = anchorId !== null && Math.hypot(p[0] - c[0], p[1] - c[1]) <= r;
    if (inside || d <= bestD) { bestD = inside ? 0 : d; best = { centre: c, radius: r, anchorId, what }; }
  };
  for (const t of list(scene, "circular_ties")) offer(xy(t.center_mm), Number(t.centerline_radius_mm), null, "tie");
  for (const f of list(scene, "section_faces")) for (const o of [f.boundary, ...(Array.isArray(f.holes) ? f.holes : [])]) if (o?.kind === "circle") offer(xy(o.center_mm), Number(o.radius_mm), null, "circle");
  for (const b of list(scene, "bars")) offer(xy(b.centre_mm ?? [b.x_mm, b.y_mm]), (Number(b.diameter_mm) || 16) / 2, idOf(b), "bar");
  return best;
}

// The point or bar a clicked point sits on (a dimension's anchor), or null.
export function anchorAt(scene, p, refs = []) {
  for (const r of refs) {
    if (r?.kind === "bar") {
      const b = list(scene, "bars").find((i) => idOf(i) === Number(r.id)), c = b ? xy(b.centre_mm ?? [b.x_mm, b.y_mm]) : null;
      if (c && Math.hypot(c[0] - p[0], c[1] - p[1]) <= 1e-6) return idOf(b);
    }
  }
  const barPoints = new Set(list(scene, "bars").map((b) => Number(b.point_id)));
  for (const q of list(scene, "points")) {
    const at = xy([q.x_mm, q.y_mm]);
    if (at && !barPoints.has(idOf(q)) && Math.hypot(at[0] - p[0], at[1] - p[1]) <= 1e-6) return idOf(q);
  }
  return null;
}

// --- the ops -------------------------------------------------------------------------------------

const pair = (p) => [p[0], p[1]];
export const xlineOp = (kind, point, extra = {}) => ({ op: "AddConstructionLine", kind, point_mm: pair(point), ...extra });
export function offsetOp(target, side, distanceMm) {
  const from = target.lineId != null ? { from_line_id: target.lineId } : { edge_mm: [pair(target.edge[0]), pair(target.edge[1])] };
  return { op: "AddConstructionLine", kind: "offset", point_mm: pair(side), ...from, distance_mm: distanceMm ?? null };
}
export function dimensionOp(kind, a, b, at, anchors = [null, null]) {
  return { op: "AddDimension", kind, a_mm: pair(a), b_mm: pair(b), at_mm: pair(at), anchor_a_id: anchors[0] ?? null, anchor_b_id: anchors[1] ?? null };
}
// A radius or diameter dimension of a circle, its point on the circle toward `at`.
export function circleDimensionOp(kind, circle, at) {
  const v = [at[0] - circle.centre[0], at[1] - circle.centre[1]], n = Math.hypot(v[0], v[1]);
  const u = n > 1e-9 ? [v[0] / n, v[1] / n] : [1, 0];
  const b = [circle.centre[0] + u[0] * circle.radius, circle.centre[1] + u[1] * circle.radius];
  return dimensionOp(kind, circle.centre, b, at, [circle.anchorId, null]);
}

// The area of a ring of points (MEASUREGEOM Area), mm², and its perimeter, mm.
export function ringArea(pts) {
  let a = 0, p = 0;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i], r = pts[(i + 1) % pts.length];
    a += q[0] * r[1] - r[0] * q[1];
    p += Math.hypot(r[0] - q[0], r[1] - q[1]);
  }
  return { area: Math.abs(a) / 2, perimeter: p };
}

// The words of `DIST`, AutoCAD's: "Distance = 400 mm, Angle in XY plane = 0°, Delta X = 400 mm,
// Delta Y = 0 mm".
export function distWords(a, b, unit = "mm") {
  const L = (mm) => `${lengthText(mm, unit)} ${unit}`;
  const ang = Math.round(((((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) + 360) % 360) * 100) / 100;
  return `Distance = ${L(Math.hypot(b[0] - a[0], b[1] - a[1]))}, Angle in XY plane = ${ang}°, Delta X = ${L(b[0] - a[0])}, Delta Y = ${L(b[1] - a[1])}`;
}

// One line naming an annotation: `Construction line at 45°`, `Linear dimension 400 mm`.
export function annotationLabel(scene, ref, unit = "mm") {
  if (ref.kind === "xline") {
    const l = xlinesOf(scene).find((x) => x.id === ref.id);
    return l ? `Construction line at ${Math.round(l.angle * 100) / 100}°` : "Construction line";
  }
  const d = dimsOf(scene).find((x) => x.id === ref.id);
  if (!d) return "Dimension";
  const kind = { linear: "Linear", aligned: "Aligned", radius: "Radius", diameter: "Diameter" }[d.kind] ?? "";
  return `${kind} dimension ${dimText(d, unit)}`.replace("dimension R ", "dimension ").replace("dimension Ø ", "dimension ");
}
