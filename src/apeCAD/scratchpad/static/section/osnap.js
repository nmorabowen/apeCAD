// Object snaps, AutoCAD's way, for the 2-D section client (client API 5 feature "osnap"; ADR 0043
// Errata 1, Proposed (prototype)). Ported from apeSection's prototype (`aids/geom.ts`), whose
// cases `tests/js/section-osnap-geom.test.mjs` keeps as the oracle: the running modes endpoint,
// midpoint, center, quadrant, intersection, perpendicular and nearest; the section's own bar
// centre and cover guide; and the seats of a bar being placed tangent inside a hoop (its corner
// bend and its legs). Polar tracking, object snap tracking, ortho and the grid resolve a cursor
// in that order (`resolvePoint`). Pure: points in mm, the view's scale (px per mm) for the
// apertures. No DOM, no module-scope state.

import { snapSegments } from "./annotate.js";

// The modes, in AutoCAD's order, with what a person reads and the typed override (`input("END")`).
export const OSNAP_MODES = Object.freeze([
  ["endpoint", "Endpoint", "END"], ["midpoint", "Midpoint", "MID"], ["center", "Center", "CEN"],
  ["quadrant", "Quadrant", "QUA"], ["intersection", "Intersection", "INT"],
  ["perpendicular", "Perpendicular", "PER"], ["nearest", "Nearest", "NEA"],
  ["barcentre", "Bar centre", "BAR"], ["cover", "Cover guide", "CVG"],
  // A bar being placed (Bar, Bar row, a host's point with `barDiameterMm`) sits tangent inside a hoop.
  ["hoopcorner", "Hoop corner", "HCO"], ["hoopleg", "Hoop leg", "HLE"],
].map(([mode, label, key]) => Object.freeze({ mode, label, key })));

export const OSNAP_MODE_NAMES = Object.freeze(OSNAP_MODES.map((m) => m.mode));
export const DEFAULT_OSNAP_MODES = Object.freeze(["endpoint", "midpoint", "center", "intersection", "perpendicular", "quadrant", "barcentre", "cover", "hoopcorner", "hoopleg"]);
export const snapLabel = (mode) => OSNAP_MODES.find((m) => m.mode === mode)?.label ?? String(mode);

// The mode a typed override names (`END`, `mid`, `Intersection`), or null.
export function overrideOf(text) {
  const t = String(text ?? "").trim().toUpperCase();
  if (t.length < 3) return null;
  const m = OSNAP_MODES.find((s) => s.key === t || s.label.toUpperCase() === t || s.mode.toUpperCase() === t);
  return m ? m.mode : null;
}

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const unit = (a) => {
  const n = Math.hypot(a[0], a[1]);
  return n > 1e-12 ? [a[0] / n, a[1] / n] : null;
};

// Where a bar of radius `rn` sits tangent inside a hoop: at each corner, in the bend (the bend's
// inner face is the corner bar's own surface, radius `r` about its centre, so the seat is
// `c + u·(r − rn)` along the outward bisector `u`; a bar of the corner bar's size sits exactly
// where it is); along each leg, on the line `Ø/2 + hoop Ø/2` inside the leg's centreline (the
// corner bars' centres offset outward by `r − rn`). `h`: {corners [{c, r}] counter-clockwise, tie}.
export function hoopSeats(h, rn) {
  const n = h.corners.length;
  const corners = [];
  const legs = [];
  for (let i = 0; i < n; i++) {
    const prev = h.corners[(i + n - 1) % n].c;
    const { c, r } = h.corners[i];
    const next = h.corners[(i + 1) % n].c;
    const a = unit(sub(c, prev));
    const b = unit(sub(c, next));
    const u = a && b ? unit(add(a, b)) : null;
    corners.push(u ? add(c, mul(u, r - rn)) : c);
    const d = unit(sub(next, c));
    if (d === null) continue;
    const out = [d[1], -d[0]]; // the right of a counter-clockwise edge: outward
    const rj = h.corners[(i + 1) % n].r;
    legs.push({ a: add(c, mul(out, r - rn)), b: add(next, mul(out, rj - rn)) });
  }
  return { corners, legs };
}

const xy = (p) => (Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])) ? [Number(p[0]), Number(p[1])] : null);
const list = (scene, key) => (scene && Array.isArray(scene[key]) ? scene[key] : []);
const ringOf = (r) => {
  if (!Array.isArray(r) || r.length < 2) return null;
  const pts = r.map(xy);
  return pts.every((p) => p !== null) ? pts : null;
};
const idOf = (o) => o?.entity_id ?? o?.id ?? null;
const barCentre = (b, pts) => xy(b.centre_mm) ?? xy([b.x_mm, b.y_mm]) ?? (b.point_id != null ? pts.get(b.point_id) ?? null : null);

// A closed ring moved inward by `d` mm, each edge on its parallel and each corner mitred (the
// cover guide's own rule, `apeCAD.section.cover`): the seats of a bar of another size than the
// guide was set for. Snap geometry only, never stored; null when it collapses.
export function insetRing(ring, d) {
  const n = ring.length;
  if (n < 3) return null;
  let area = 0;
  ring.forEach((p, i) => (area += cross(p, ring[(i + 1) % n])));
  const s = area >= 0 ? 1 : -1; // counter-clockwise: the inside is on the left
  const lines = ring.map((a, i) => {
    const u = unit(sub(ring[(i + 1) % n], a));
    return u ? { p: add(a, mul([-u[1] * s, u[0] * s], d)), d: u } : null;
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    const l0 = lines[(i + n - 1) % n], l1 = lines[i];
    if (!l0 || !l1) return null;
    const den = cross(l0.d, l1.d);
    out.push(Math.abs(den) < 1e-9 ? l1.p : add(l0.p, mul(l0.d, cross(sub(l1.p, l0.p), l1.d) / den)));
  }
  let after = 0;
  out.forEach((p, i) => (after += cross(p, out[(i + 1) % n])));
  return Math.sign(after) === Math.sign(area) && Math.abs(after) < Math.abs(area) ? out : null;
}

// The bar-centre ring of guide `g` for a bar of `seat.barD` (and a tie of `seat.tieD`, else the
// guide's): the guide's own ring when the sizes are its own, else its cover ring moved inward by
// tie + bar / 2 (`cover + tie + bar / 2` from the face, as `SetCover` places it).
function seatRing(g, seat, own = ringOf(g.bar_centre_ring_mm)) {
  if (!seat || !(seat.barD > 0)) return own;
  const tie = seat.tieD > 0 ? seat.tieD : Number(g.tie_diameter_mm);
  if (Math.abs(seat.barD - Number(g.bar_diameter_mm)) < 1e-9 && Math.abs(tie - Number(g.tie_diameter_mm)) < 1e-9) return own;
  const cover = ringOf(g.cover_ring_mm);
  return cover && Number.isFinite(tie) ? insetRing(cover, tie + seat.barD / 2) ?? own : own;
}

// The snappable geometry of a client scene, plus construction lines `{through, angle}` (degrees;
// the scene's own, feature "annotations", come through `osnap-session.js`) and its dimensions:
// {segs [{a, b, ref}], circles [{c, r, ref}], lines [{p, d, ref}], ends [pt], endRefs, bars
// [{c, r, ref}], guides [{ring, ref}], hoops [{corners, tie, ref}]}. A `ref` names what a snap
// came from: {kind, id, edge_index} (a face's boundary edge carries its index). `seat`
// ({barD, tieD} mm, or null): the size of a bar being placed; a cover guide's bar-centre ring is
// then that bar's (`seatRing`).
export function geometryOf(scene, xlines = [], seat = null) {
  const geo = { segs: [], circles: [], lines: [], ends: [], endRefs: [], bars: [], guides: [], hoops: [] };
  for (const x of xlines) {
    const a = (Number(x.angle) * Math.PI) / 180, p = xy(x.through);
    if (p) geo.lines.push({ p, d: [Math.cos(a), Math.sin(a)], ref: { kind: "xline", id: x.id ?? null } });
  }
  const ring = (r, ref, closed = true, edges = false) => {
    if (!r) return;
    const n = closed ? r.length : r.length - 1;
    for (let i = 0; i < n; i++) geo.segs.push({ a: r[i], b: r[(i + 1) % r.length], ref: edges ? { ...ref, edge_index: i } : ref });
    for (const p of r) { geo.ends.push(p); geo.endRefs.push(ref); }
  };
  const circle = (c, r, ref) => { if (c && r > 0) geo.circles.push({ c, r, ref }); };
  for (const seg of snapSegments(scene)) ring([seg.a, seg.b], seg.ref, false); // dimensions (ADR 0044)
  const pts = new Map();
  for (const p of list(scene, "points")) {
    const at = xy(p.position) ?? xy([p.x_mm, p.y_mm]);
    if (at && idOf(p) != null) pts.set(idOf(p), at);
  }
  const barPoints = new Set(list(scene, "bars").map((b) => b.point_id).filter((v) => v != null));
  for (const [id, at] of pts) if (!barPoints.has(id)) { geo.ends.push(at); geo.endRefs.push({ kind: "point", id }); }
  for (const f of list(scene, "concrete_faces")) {
    const ref = { kind: "face", id: idOf(f) };
    ring(ringOf(f.outer_mm ?? f.ring_mm) ?? ringOf((f.point_ids || []).map((id) => pts.get(id))), ref, true, true);
    for (const o of f.openings_mm ?? []) ring(ringOf(o), ref);
  }
  for (const f of list(scene, "section_faces")) {
    const ref = { kind: "face", id: idOf(f) };
    [f.boundary, ...(Array.isArray(f.holes) ? f.holes : [])].forEach((loop, k) => {
      const o = loop ?? {};
      if (o.kind === "circle") circle(xy(o.center_mm), Number(o.radius_mm), ref);
      else ring(ringOf(o.ring_mm), ref, true, k === 0);
    });
  }
  for (const l of list(scene, "wall_legs")) {
    const ref = { kind: "leg", id: idOf(l) }, outline = ringOf(l.outline_mm);
    if (outline && outline.length >= 3) ring(outline, ref);
    else {
      const a = xy(l.axis_start_mm ?? l.start_mm), b = xy(l.axis_end_mm ?? l.end_mm);
      if (a && b) ring([a, b], ref, false);
    }
  }
  const bars = new Map(list(scene, "bars").map((b) => [Number(idOf(b)), b]));
  for (const h of list(scene, "hoops")) {
    const ref = { kind: "hoop", id: idOf(h) };
    ring(ringOf(h.display_ring_mm ?? h.ring_mm), ref);
    const corners = (Array.isArray(h.bar_ids) ? h.bar_ids : [])
      .map((id) => bars.get(Number(id)))
      .map((b) => (b ? { c: barCentre(b, pts), r: (Number(b.diameter_mm) || 16) / 2, id: idOf(b) } : null))
      .filter((x) => x !== null && x.c !== null);
    if (corners.length < 3) continue;
    let area = 0; // counter-clockwise, as apeCAD stores the hull
    corners.forEach((p, i) => (area += cross(p.c, corners[(i + 1) % corners.length].c)));
    if (area < 0) corners.reverse();
    geo.hoops.push({ corners, tie: Number(h.diameter_mm) || 10, ref });
  }
  for (const t of list(scene, "crossties")) {
    const a = xy(t.start_mm), b = xy(t.end_mm);
    if (a && b) ring([a, b], { kind: "crosstie", id: idOf(t) }, false);
  }
  for (const g of list(scene, "cover_guides")) {
    const ref = { kind: "cover", id: g.face_id ?? g.target_id ?? null };
    const own = ringOf(g.bar_centre_ring_mm), seats = seatRing(g, seat, own);
    // While a bar of another size is placed, the guide's own bar-centre ring is not a seat: its
    // corners are neither endpoints nor cover points, so the seat at the placed size wins.
    for (const r of seats !== own ? [ringOf(g.cover_ring_mm)] : [ringOf(g.cover_ring_mm), own]) {
      ring(r, ref);
      if (r) geo.guides.push({ ring: r, ref, seat: r === own });
    }
    // A ring for another bar size is a cover snap only: its corners are not endpoints, so a hoop's
    // corner seat (and its "a bar is already here") keeps the corner it shares with them.
    if (seats && seats !== own) geo.guides.push({ ring: seats, ref, seat: true });
  }
  for (const t of list(scene, "circular_ties")) circle(xy(t.center_mm), Number(t.centerline_radius_mm), { kind: "tie", id: idOf(t) });
  for (const b of list(scene, "bars")) {
    const c = barCentre(b, pts), r = (Number(b.diameter_mm) || 16) / 2, ref = { kind: "bar", id: idOf(b) };
    circle(c, r, ref);
    if (c) geo.bars.push({ c, r, ref });
  }
  return geo;
}

// --- distances and intersections ---------------------------------------------------------------

export function closestOnSeg(p, s) {
  const d = sub(s.b, s.a), len2 = dot(d, d);
  if (len2 <= 1e-12) return { point: s.a, t: 0 };
  const t = Math.max(0, Math.min(1, dot(sub(p, s.a), d) / len2));
  return { point: add(s.a, mul(d, t)), t };
}
export const footOnLine = (p, l) => add(l.p, mul(l.d, dot(sub(p, l.p), l.d)));
export const closestOnCircle = (p, c) => add(c.c, mul(unit(sub(p, c.c)) ?? [1, 0], c.r));

const EPS = 1e-9;
const linOfSeg = (s) => ({ p: s.a, d: sub(s.b, s.a), lo: 0, hi: 1 });
const linOfLine = (l) => ({ p: l.p, d: l.d, lo: -Infinity, hi: Infinity });

function linLin(a, b) {
  const den = cross(a.d, b.d);
  if (Math.abs(den) < 1e-12) return [];
  const w = sub(b.p, a.p), t = cross(w, b.d) / den, u = cross(w, a.d) / den;
  if (t < a.lo - EPS || t > a.hi + EPS || u < b.lo - EPS || u > b.hi + EPS) return [];
  return [add(a.p, mul(a.d, t))];
}

function linCircle(a, c) {
  const f = sub(a.p, c.c), A = dot(a.d, a.d), B = 2 * dot(f, a.d), C = dot(f, f) - c.r * c.r;
  const disc = B * B - 4 * A * C;
  if (A < 1e-12 || disc < -1e-9) return [];
  const s = Math.sqrt(Math.max(0, disc));
  const ts = disc <= 1e-9 ? [-B / (2 * A)] : [(-B - s) / (2 * A), (-B + s) / (2 * A)];
  return ts.filter((t) => t >= a.lo - EPS && t <= a.hi + EPS).map((t) => add(a.p, mul(a.d, t)));
}

function circleCircle(a, b) {
  const d = dist(a.c, b.c);
  if (d < 1e-9 || d > a.r + b.r + 1e-9 || d < Math.abs(a.r - b.r) - 1e-9) return [];
  const x = (d * d + a.r * a.r - b.r * b.r) / (2 * d), h = Math.sqrt(Math.max(0, a.r * a.r - x * x));
  const u = mul(sub(b.c, a.c), 1 / d), m = add(a.c, mul(u, x)), n = [-u[1], u[0]];
  return h < 1e-9 ? [m] : [add(m, mul(n, h)), sub(m, mul(n, h))];
}

// Every point where two primitives ({seg}, {line} or {circle}) meet: segments within their ends.
export function intersections(p, q) {
  const lin = (x) => ("seg" in x ? linOfSeg(x.seg) : "line" in x ? linOfLine(x.line) : null);
  const a = lin(p), b = lin(q);
  if (a && b) return linLin(a, b);
  if (a && "circle" in q) return linCircle(a, q.circle);
  if (b && "circle" in p) return linCircle(b, p.circle);
  if ("circle" in p && "circle" in q) return circleCircle(p.circle, q.circle);
  return [];
}

function distToPrim(p, x) {
  if ("seg" in x) return dist(p, closestOnSeg(p, x.seg).point);
  if ("line" in x) return dist(p, footOnLine(p, x.line));
  return Math.abs(dist(p, x.circle.c) - x.circle.r);
}
const nearestOnPrim = (p, x) => ("seg" in x ? closestOnSeg(p, x.seg).point : "line" in x ? footOnLine(p, x.line) : closestOnCircle(p, x.circle));

// The perpendicular from `from` onto a primitive, its foot nearest `near` (a segment: within it).
export function perpendicularFoot(from, x, near) {
  if ("seg" in x) {
    const d = sub(x.seg.b, x.seg.a), len2 = dot(d, d);
    if (len2 <= 1e-12) return null;
    const t = dot(sub(from, x.seg.a), d) / len2;
    return t >= -EPS && t <= 1 + EPS ? add(x.seg.a, mul(d, t)) : null;
  }
  if ("line" in x) return footOnLine(from, x.line);
  const u = unit(sub(from, x.circle.c));
  if (u === null) return null;
  const p1 = add(x.circle.c, mul(u, x.circle.r)), p2 = sub(x.circle.c, mul(u, x.circle.r));
  return dist(p1, near) <= dist(p2, near) ? p1 : p2;
}

// --- object snap ---------------------------------------------------------------------------------

const RANK = { hoopcorner: 0, endpoint: 0, midpoint: 0, center: 0, quadrant: 0, intersection: 0, barcentre: 0, cover: 0, hoopleg: 1, perpendicular: 1, nearest: 2 };

// The object snap at `cursor` (mm) within `aperture` px at `scale` px/mm, among `modes`: a point
// snap first, then a leg seat, a cover guide's edge or perpendicular (from `from`), then nearest;
// the nearest to the cursor within each rank. `barR`: the radius of a bar being placed (the hoop
// seats are offered only then). `sticky`: a seat is being picked (a bar placed, a hoop or
// crosstie by points); a cover guide's corner then captures the cursor from twice the aperture,
// ahead of a point on its edges. Returns {point, mode, refs} or null.
export function findSnap(geo, cursor, scale, modes, from = null, aperture = 10, barR = null, sticky = false) {
  const tol = aperture / Math.max(scale, 1e-9);
  let best = null;
  const offer = (point, mode, d = dist(point, cursor), refs = [], rank = RANK[mode], cap = tol) => {
    if (!modes.has(mode) || d > cap) return;
    if (best === null || rank < best.rank || (rank === best.rank && d < best.d - 1e-12)) best = { point: [point[0], point[1]], mode, d, rank, refs };
  };
  if (barR !== null && barR > 0 && (modes.has("hoopcorner") || modes.has("hoopleg"))) {
    for (const h of geo.hoops ?? []) {
      const seats = hoopSeats(h, barR), refs = h.ref ? [h.ref] : [];
      // A seat pick: a hoop's corner seat goes ahead of any other point in the aperture (a guide's
      // corner for another bar size sits a millimetre or two off it).
      seats.corners.forEach((c, i) => offer(c, "hoopcorner", undefined, h.corners[i]?.id != null ? [...refs, { kind: "bar", id: h.corners[i].id }] : refs, sticky ? -2 : RANK.hoopcorner));
      if (modes.has("hoopleg")) for (const l of seats.legs) offer(closestOnSeg(cursor, l).point, "hoopleg", undefined, refs);
    }
  }
  const ends = geo.ends ?? [];
  if (modes.has("endpoint")) ends.forEach((e, i) => offer(e, "endpoint", undefined, geo.endRefs?.[i] ? [geo.endRefs[i]] : []));
  const refsOf = (x) => (x.ref ? [x.ref] : []);
  if (modes.has("midpoint")) for (const s of geo.segs) offer(mul(add(s.a, s.b), 0.5), "midpoint", undefined, refsOf(s));
  if (modes.has("barcentre")) {
    for (const b of geo.bars ?? []) {
      const dc = dist(cursor, b.c);
      if (dc <= b.r || dc <= tol) offer(b.c, "barcentre", Math.min(dc, tol), refsOf(b));
    }
  }
  if (modes.has("cover")) {
    for (const g of geo.guides ?? []) {
      g.ring.forEach((v, i) => {
        // A seat pick: the seat ring's corner (at the placed bar's size) goes ahead of an endpoint.
        offer(v, "cover", undefined, refsOf(g), sticky && g.seat ? -1 : undefined, sticky ? 2 * tol : tol);
        offer(closestOnSeg(cursor, { a: v, b: g.ring[(i + 1) % g.ring.length] }).point, "cover", undefined, refsOf(g), 1);
      });
    }
  }
  for (const c of geo.circles) {
    const dc = dist(cursor, c.c), onEdge = Math.abs(dc - c.r);
    if (modes.has("center") && (dc <= tol || onEdge <= tol)) offer(c.c, "center", Math.min(dc, onEdge), refsOf(c));
    if (modes.has("quadrant")) for (const q of [[c.r, 0], [0, c.r], [-c.r, 0], [0, -c.r]]) offer(add(c.c, q), "quadrant", undefined, refsOf(c));
  }
  const near = [
    ...geo.segs.map((seg) => ({ seg, ref: seg.ref })),
    ...geo.lines.map((line) => ({ line, ref: line.ref })),
    ...geo.circles.map((circle) => ({ circle, ref: circle.ref })),
  ].filter((x) => distToPrim(cursor, x) <= tol);
  if (modes.has("intersection")) {
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) for (const p of intersections(near[i], near[j])) offer(p, "intersection", undefined, [...refsOf(near[i]), ...refsOf(near[j])]);
    }
  }
  if (modes.has("perpendicular") && from !== null) {
    for (const x of near) {
      const f = perpendicularFoot(from, x, cursor);
      // As in AutoCAD, hovering the object is enough: the foot may be off the cursor.
      if (f !== null && dist(f, from) > 1e-9) offer(f, "perpendicular", distToPrim(cursor, x), refsOf(x));
    }
  }
  if (modes.has("nearest")) for (const x of near) offer(nearestOnPrim(cursor, x), "nearest", undefined, refsOf(x));
  return best === null ? null : { point: best.point, mode: best.mode, refs: best.refs };
}

// --- ortho, grid, polar, tracking ----------------------------------------------------------------

export const orthoPoint = (from, p) => (Math.abs(p[0] - from[0]) >= Math.abs(p[1] - from[1]) ? [p[0], from[1]] : [from[0], p[1]]);
export const gridPoint = (p, step) => (step > 0 ? [Math.round(p[0] / step) * step, Math.round(p[1] / step) * step] : p);

// An angle in degrees, in [0, 360), with no -0 and no 359.9999.
export function normDeg(a) {
  const r = ((a % 360) + 360) % 360, s = Math.round(r * 1e6) / 1e6;
  return s >= 360 ? 0 : s;
}

// Polar tracking: the cursor on the nearest ray from `from` at a multiple of `inc` degrees, when
// within `tolPx` of it: {point, angle, dist} or null.
export function polarSnap(from, cursor, inc, scale, tolPx = 12) {
  const v = sub(cursor, from), r = Math.hypot(v[0], v[1]);
  if (r * scale < 4 || !(inc > 0)) return null;
  const k = Math.round((Math.atan2(v[1], v[0]) * 180) / Math.PI / inc) * inc;
  const u = [Math.cos((k * Math.PI) / 180), Math.sin((k * Math.PI) / 180)];
  const t = dot(v, u);
  if (t <= 0 || Math.abs(cross(u, v)) * scale > tolPx) return null;
  return { point: add(from, mul(u, t)), angle: normDeg(k), dist: t };
}

// The angles a tracking line takes: 0 and 90 (both ways), and polar's multiples when on.
export function trackAngles(polarInc) {
  const step = polarInc !== null && polarInc > 0 && polarInc < 90 ? polarInc : 90;
  const out = [];
  for (let a = 0; a < 180 - 1e-9; a += step) out.push(a);
  return out;
}

// Object snap tracking (and polar from `polar.from`): the cursor on an alignment line through an
// acquired point, or at the intersection of two such lines, within `tolPx`: {point, guides
// [{from, angle}]} or null. Guides run from their points toward the result.
export function trackSnap(cursor, acquired, angles, scale, polar = null, tolPx = 8) {
  const tol = tolPx / Math.max(scale, 1e-9), cands = [];
  const ray = (p, a, isRay) => cands.push({ line: { p, d: [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)] }, from: p, ray: isRay });
  for (const p of acquired) for (const a of angles) ray(p, a, false);
  if (polar !== null && polar.inc > 0) for (let a = 0; a < 360 - 1e-9; a += polar.inc) ray(polar.from, a, true);
  const near = cands.filter((c) => {
    const v = sub(cursor, c.line.p);
    return !(c.ray && dot(v, c.line.d) <= 0) && Math.abs(cross(c.line.d, v)) <= tol;
  });
  if (near.length === 0) return null;
  const guide = (c, to) => ({ from: c.from, angle: normDeg((Math.atan2(to[1] - c.from[1], to[0] - c.from[0]) * 180) / Math.PI) });
  let best = null;
  for (let i = 0; i < near.length; i++) {
    for (let j = i + 1; j < near.length; j++) {
      const a = near[i], b = near[j];
      if (Math.abs(cross(a.line.d, b.line.d)) < 1e-9) continue;
      const [p] = linLin(linOfLine(a.line), linOfLine(b.line));
      if (!p) continue;
      const d = dist(p, cursor);
      if (d <= tol * 1.5 && (best === null || d < best.d)) best = { point: p, guides: [guide(a, p), guide(b, p)], d };
    }
  }
  if (best !== null) return { point: best.point, guides: best.guides };
  let one = null;
  for (const c of near) {
    const p = footOnLine(cursor, c.line), d = dist(p, cursor);
    if (one === null || d < one.d) one = { point: p, c, d };
  }
  return dist(one.point, one.c.from) > 1e-9 ? { point: one.point, guides: [guide(one.c, one.point)] } : { point: one.point, guides: [] };
}

// --- the point a cursor means ---------------------------------------------------------------------

// `i`: {cursor, scale, geo, osnap (running snap on), modes (a Set), override (a one-shot mode or
// null), barR?, sticky? (`findSnap`), from (the previous point or null), grid (the step when snap to grid is on, else
// null), ortho, polar (the increment when on, else null), track (acquired points or null),
// aperture?}. AutoCAD's order: an override, the running object snap, then object snap tracking
// and polar, then the grid, then ortho, else the cursor itself. `rejected`: an override that
// found nothing (the click is refused).
export function resolvePoint(i) {
  const none = { point: i.cursor, snap: null, guides: [], polar: null, rejected: null };
  if (i.override !== null) {
    const s = findSnap(i.geo, i.cursor, i.scale, new Set([i.override]), i.from, i.aperture ?? 14, i.barR ?? null, i.sticky === true);
    return s ? { ...none, point: s.point, snap: s } : { ...none, rejected: i.override };
  }
  if (i.osnap) {
    const s = findSnap(i.geo, i.cursor, i.scale, i.modes, i.from, i.aperture ?? 10, i.barR ?? null, i.sticky === true);
    if (s) return { ...none, point: s.point, snap: s };
  }
  if (i.track !== null && i.track.length > 0) {
    const t = trackSnap(i.cursor, i.track, trackAngles(i.polar), i.scale, i.polar !== null && i.from !== null ? { from: i.from, inc: i.polar } : null);
    if (t) {
      const fromPolar = i.from !== null && t.guides.length === 1 && t.guides[0].from === i.from;
      return { ...none, point: t.point, guides: t.guides, polar: fromPolar ? { angle: t.guides[0].angle, dist: dist(i.from, t.point) } : null };
    }
  }
  if (i.polar !== null && i.from !== null) {
    const p = polarSnap(i.from, i.cursor, i.polar, i.scale);
    if (p) return { ...none, point: p.point, guides: [{ from: i.from, angle: p.angle }], polar: { angle: p.angle, dist: p.dist } };
  }
  const base = i.grid !== null ? gridPoint(i.cursor, i.grid) : i.cursor;
  if (i.ortho && i.from !== null) return { ...none, point: orthoPoint(i.from, base) };
  return { ...none, point: base };
}

// A typed distance along where the cursor points from `from` (direct distance entry).
export function alongCursor(from, cursor, length) {
  const u = unit(sub(cursor, from));
  return u ? add(from, mul(u, length)) : null;
}
