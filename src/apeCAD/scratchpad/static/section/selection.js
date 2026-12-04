// The section client's selection, AutoCAD's way (client API 5 features "selection" and
// "grips"; ADR 0043 Errata 2, Proposed (prototype)). Ported from apeSection's prototype
// (`web/src/areas/drawing/selection.ts`), whose cases `tests/js/section-selection.test.mjs`
// keeps as the oracle: what a click hits and in which order a cursor's candidates cycle, what a
// window (left to right, wholly inside) or a crossing box (right to left, touching) takes, the
// filters (all, similar, by kind), the grips of the selected objects, and what a Delete removes.
//
// Every drawn entity is picked on its own ("when we erase a tie we don't erase also the
// longitudinal rebar"): a bar, a hoop, a crosstie, a spiral, a wall leg, a face, a cover guide,
// also when a template drew it. A template is taken whole only on purpose (a double-click on a
// part, or a host's `setSelection` with its id). Where marks overlap, the one drawn on top and
// nearest the cursor wins (bar > crosstie > hoop > spiral > cover guide > wall leg > face).
// A ref is `{id, kind}`, kind one of SELECT_KINDS. Pure: no DOM, no module-scope state.

import { annotationLabel, annotationShapes } from "./annotate.js";
import { lengthText } from "./input-parse.js";

// "xline" and "dimension": the Construction layer (feature "annotations", ADR 0043 Errata 3).
export const SELECT_KINDS = Object.freeze(["bar", "face", "hoop", "crosstie", "leg", "circular", "cover", "template", "xline", "dimension"]);

const idOf = (item) => Number(item?.entity_id ?? item?.id);
const xy = (p) => (Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])) ? [Number(p[0]), Number(p[1])] : null);
const ringOf = (r, min = 3) => {
  if (!Array.isArray(r) || r.length < min) return null;
  const pts = r.map(xy);
  return pts.every((p) => p !== null) ? pts : null;
};
const list = (scene, key) => (scene && Array.isArray(scene[key]) ? scene[key] : []);

function loopOf(boundary) {
  const b = boundary ?? {};
  if (b.kind === "ring") {
    const ring = ringOf(b.ring_mm);
    return ring ? { ring } : null;
  }
  if (b.kind === "circle") {
    const c = xy(b.center_mm), r = Number(b.radius_mm);
    return c && r > 0 ? { centre: c, radius: r } : null;
  }
  return null;
}

// Every selectable drawn entity of the scene: `{ref, layer, disc | loops | ring | segment | circle}`.
export function shapesOf(scene) {
  const out = [];
  for (const f of list(scene, "concrete_faces")) {
    const outer = ringOf(f.outer_mm ?? f.ring_mm);
    if (!outer) continue;
    const holes = (f.openings_mm ?? []).map((r) => ringOf(r)).filter((r) => r !== null);
    out.push({ ref: { id: idOf(f), kind: "face" }, layer: "concrete", loops: [{ ring: outer }, ...holes.map((ring) => ({ ring }))] });
  }
  for (const f of list(scene, "section_faces")) {
    const role = String(f.role);
    if (role !== "concrete" && role !== "steel" && role !== "void") continue;
    const outer = loopOf(f.boundary);
    if (!outer) continue;
    const holes = (f.holes ?? []).map(loopOf).filter((l) => l !== null);
    out.push({ ref: { id: idOf(f), kind: "face" }, layer: role, loops: [outer, ...holes] });
  }
  for (const g of list(scene, "cover_guides")) {
    const ring = ringOf(g.cover_ring_mm);
    if (ring) out.push({ ref: { id: idOf(g), kind: "cover" }, layer: "cover", ring });
  }
  for (const l of list(scene, "wall_legs")) {
    const a = xy(l.axis_start_mm ?? l.start_mm), b = xy(l.axis_end_mm ?? l.end_mm);
    if (a && b) out.push({ ref: { id: idOf(l), kind: "leg" }, layer: "leg", segment: [a, b] });
  }
  for (const h of list(scene, "hoops")) {
    const ring = ringOf(h.display_ring_mm ?? h.ring_mm, 2);
    if (ring) out.push({ ref: { id: idOf(h), kind: "hoop" }, layer: "hoop", ring });
  }
  for (const t of list(scene, "crossties")) {
    const a = xy(t.start_mm), b = xy(t.end_mm);
    if (a && b) out.push({ ref: { id: idOf(t), kind: "crosstie" }, layer: "crosstie", segment: [a, b] });
  }
  for (const t of list(scene, "circular_ties")) {
    const c = xy(t.center_mm), r = Number(t.centerline_radius_mm);
    if (c && r > 0) out.push({ ref: { id: idOf(t), kind: "circular" }, layer: "circular-tie", circle: { centre: c, radius: r } });
  }
  for (const b of list(scene, "bars")) {
    const c = xy(b.centre_mm ?? [b.x_mm, b.y_mm]);
    if (c) out.push({ ref: { id: idOf(b), kind: "bar" }, layer: "bar", disc: { centre: c, radius: (Number(b.diameter_mm) || 16) / 2 } });
  }
  return [...out, ...annotationShapes(scene)]; // a `line` (infinite) and `segs`
}

// --- geometry --------------------------------------------------------------------------------

export function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function pointInPolygon(pt, ring) {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const inLoop = (pt, loop) => (loop.ring ? pointInPolygon(pt, loop.ring) : Math.hypot(pt[0] - loop.centre[0], pt[1] - loop.centre[1]) < loop.radius);

// The order marks are drawn in, top first: where two are as near the cursor, the upper wins.
const HIT_LAYERS = ["bar", "crosstie", "hoop", "circular-tie", "cover", "leg", "dimension", "xline", "void", "steel", "concrete"];
// Within this many pixels of the cursor a mark counts as "on it": the one on top wins among them.
const ON_IT_PX = 1.5;

function ringDistance(sp, view, ring) {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, distToSegment(sp, view.worldToScreen(ring[i]), view.worldToScreen(ring[(i + 1) % ring.length])));
  return d;
}

// How far (screen px) the cursor is from a shape's drawn mark, or null beyond the aperture. A bar
// is its filled disc (0 inside); a face is its outline, or the aperture inside it (a fill is the
// last thing a click means).
function markDistance(s, sp, world, view, aperture) {
  let d = Infinity;
  if (s.disc) {
    const c = view.worldToScreen(s.disc.centre);
    d = Math.max(0, Math.hypot(c[0] - sp[0], c[1] - sp[1]) - Math.max(3, s.disc.radius * view.scale));
  } else if (s.segment) d = distToSegment(sp, view.worldToScreen(s.segment[0]), view.worldToScreen(s.segment[1]));
  else if (s.segs) for (const [a, b] of s.segs) d = Math.min(d, distToSegment(sp, view.worldToScreen(a), view.worldToScreen(b)));
  else if (s.line) d = Math.abs((world[0] - s.line.p[0]) * -s.line.d[1] + (world[1] - s.line.p[1]) * s.line.d[0]) * view.scale;
  else if (s.circle) {
    const c = view.worldToScreen(s.circle.centre);
    d = Math.abs(Math.hypot(sp[0] - c[0], sp[1] - c[1]) - s.circle.radius * view.scale);
  } else if (s.ring) d = ringDistance(sp, view, s.ring);
  else if (s.loops) {
    for (const l of s.loops) {
      const c = l.ring ? null : view.worldToScreen(l.centre);
      d = Math.min(d, l.ring ? ringDistance(sp, view, l.ring) : Math.abs(Math.hypot(sp[0] - c[0], sp[1] - c[1]) - l.radius * view.scale));
    }
    const [outer, ...holes] = s.loops;
    if (d > aperture && outer && inLoop(world, outer) && !holes.some((h) => inLoop(world, h))) d = aperture;
  }
  return d <= aperture ? d : null;
}

// Everything under the screen point `sp`, the one a click takes first: the marks the cursor is on
// (within 1.5 px) by the drawing order, then the others by distance. A crosstie's end over a bar
// is the bar first and the crosstie second (Shift+Space cycles); just off the disc, the tie.
export function hitCandidates(shapes, sp, view, aperture = 10) {
  const world = view.screenToWorld(sp);
  const found = [];
  for (const s of shapes) {
    const d = markDistance(s, sp, world, view, aperture);
    if (d !== null) found.push({ s, d, rank: HIT_LAYERS.indexOf(s.layer) });
  }
  found.sort((a, b) => {
    const ao = a.d <= ON_IT_PX, bo = b.d <= ON_IT_PX;
    if (ao !== bo) return ao ? -1 : 1;
    if (ao) return a.rank - b.rank || a.d - b.d;
    return a.d - b.d || a.rank - b.rank;
  });
  return found.map((f) => f.s);
}

export const hitTest = (shapes, sp, view, aperture = 10) => hitCandidates(shapes, sp, view, aperture)[0] ?? null;

// --- window and crossing -------------------------------------------------------------------------

// AutoCAD's rule: dragged left to right is a window, right to left a crossing.
export const boxMode = (startX, endX) => (endX >= startX ? "window" : "crossing");
export const boxOf = (a, b) => ({ minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]), maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]) });
const inBox = (p, b) => p[0] >= b.minX && p[0] <= b.maxX && p[1] >= b.minY && p[1] <= b.maxY;
const corners = (b) => [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];

function segmentsCross(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const on = (p, q, r) => Math.min(p[0], r[0]) <= q[0] && q[0] <= Math.max(p[0], r[0]) && Math.min(p[1], r[1]) <= q[1] && q[1] <= Math.max(p[1], r[1]);
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && on(a, c, b)) || (o2 === 0 && on(a, d, b)) || (o3 === 0 && on(c, a, d)) || (o4 === 0 && on(c, b, d));
}

// Does the segment ab touch the box (an end inside, or it crosses an edge)?
export function segmentTouchesBox(a, b, box) {
  if (inBox(a, box) || inBox(b, box)) return true;
  const c = corners(box);
  return c.some((p, i) => segmentsCross(a, b, p, c[(i + 1) % 4]));
}

function circleTouchesBox(centre, r, box, filled) {
  const nx = Math.max(box.minX, Math.min(centre[0], box.maxX)), ny = Math.max(box.minY, Math.min(centre[1], box.maxY));
  if (Math.hypot(centre[0] - nx, centre[1] - ny) > r) return false;
  if (filled) return true;
  // A circle's line: touched unless the box is wholly inside the circle.
  return Math.max(...corners(box).map(([x, y]) => Math.hypot(centre[0] - x, centre[1] - y))) >= r;
}

function ringTouchesBox(ring, box) {
  for (let i = 0; i < ring.length; i++) if (segmentTouchesBox(ring[i], ring[(i + 1) % ring.length], box)) return true;
  return false;
}

// The world points that bound a shape (for the window test).
function extentPoints(s) {
  const circlePts = (c, r) => [[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]];
  if (s.disc) return circlePts(s.disc.centre, s.disc.radius);
  if (s.circle) return circlePts(s.circle.centre, s.circle.radius);
  if (s.segment) return [...s.segment];
  if (s.segs) return s.segs.flat();
  if (s.line) return []; // infinite: a window never holds it
  if (s.ring) return s.ring;
  const outer = s.loops?.[0];
  if (!outer) return [];
  return outer.ring ? outer.ring : circlePts(outer.centre, outer.radius);
}

// A window takes what is wholly inside; a crossing also what touches its edge. A crossing box
// wholly inside a face does not take the face, as a crossing inside a closed polyline in AutoCAD.
export function shapeInBox(s, box, mode) {
  const pts = extentPoints(s);
  if (pts.length > 0 && pts.every((p) => inBox(p, box))) return true;
  if (mode === "window") return false;
  if (s.disc) return circleTouchesBox(s.disc.centre, s.disc.radius, box, true);
  if (s.circle) return circleTouchesBox(s.circle.centre, s.circle.radius, box, false);
  if (s.segment) return segmentTouchesBox(s.segment[0], s.segment[1], box);
  if (s.segs) return s.segs.some(([a, b]) => segmentTouchesBox(a, b, box));
  if (s.line) { const far = (k) => [s.line.p[0] + s.line.d[0] * k, s.line.p[1] + s.line.d[1] * k]; return segmentTouchesBox(far(-1e9), far(1e9), box); }
  if (s.ring) return ringTouchesBox(s.ring, box);
  return (s.loops ?? []).some((l) => (l.ring ? ringTouchesBox(l.ring, box) : circleTouchesBox(l.centre, l.radius, box, false)));
}

// --- refs, templates and the selection set ---------------------------------------------------------

export const sameRef = (a, b) => a.id === b.id && a.kind === b.kind;

// The template that owns entity `id` (a child), or null.
export const templateOwning = (scene, id) => list(scene, "templates").find((t) => Array.isArray(t.child_ids) && t.child_ids.includes(id)) ?? null;

// The template a part belongs to, as a ref (a double-click), or null for a free entity.
export function templateRefOf(scene, ref) {
  if (ref.kind === "template") return ref;
  const t = templateOwning(scene, ref.id);
  return t ? { id: idOf(t), kind: "template" } : null;
}

// The template whose parts these all are, when every ref is a part of the same one, else null.
export function commonTemplate(scene, refs) {
  if (refs.length < 2) return null;
  let found = null;
  for (const r of refs) {
    if (r.kind === "template") return null;
    const t = templateOwning(scene, r.id);
    if (t === null || (found !== null && idOf(found) !== idOf(t))) return null;
    found = t;
  }
  return found;
}

// Without duplicates, and without the parts of a template that is itself selected.
export function normalise(scene, refs) {
  const out = [];
  for (const r of refs) if (!out.some((o) => sameRef(o, r))) out.push(r);
  const templates = new Set(out.filter((r) => r.kind === "template").map((r) => r.id));
  if (templates.size === 0) return out;
  return out.filter((r) => {
    if (r.kind === "template") return true;
    const t = templateOwning(scene, r.id);
    return !(t && templates.has(idOf(t)));
  });
}

// Shift+click: the ref goes when it is in, else joins.
export const toggle = (refs, ref) => (refs.some((r) => sameRef(r, ref)) ? refs.filter((r) => !sameRef(r, ref)) : [...refs, ref]);

// What a window or crossing takes: each entity, one by one, a template's parts included.
export const boxSelect = (scene, shapes, box, mode) => normalise(scene, shapes.filter((s) => shapeInBox(s, box, mode)).map((s) => s.ref));

// Ctrl+A: everything drawn, one by one (a template's parts included).
export const selectAll = (scene) => normalise(scene, shapesOf(scene).map((s) => s.ref));

const KIND_LISTS = {
  bar: ["bars"], face: ["concrete_faces", "section_faces"], hoop: ["hoops"], crosstie: ["crossties"],
  leg: ["wall_legs"], circular: ["circular_ties"], cover: ["cover_guides"], template: ["templates"],
  xline: ["construction_lines"], dimension: ["dimensions"],
};

// Every entity of a kind, one by one (a template's bars and hoops included).
export function selectKind(scene, kind) {
  if (!Object.hasOwn(KIND_LISTS, kind)) return [];
  return KIND_LISTS[kind].flatMap((key) => list(scene, key).map((item) => ({ id: idOf(item), kind })));
}

export function itemOf(scene, ref) {
  for (const key of KIND_LISTS[ref.kind] ?? []) {
    const found = list(scene, key).find((i) => idOf(i) === ref.id);
    if (found) return found;
  }
  return null;
}

// The ref of entity `id` in the scene (the first kind that has it), or null.
export function refOf(scene, id) {
  for (const kind of SELECT_KINDS) if (itemOf(scene, { id, kind }) !== null) return { id, kind };
  return null;
}

// Select similar: the same kinds; bars of the same sizes, templates of the same kind.
export function selectSimilar(scene, refs) {
  const out = [];
  for (const kind of new Set(refs.map((r) => r.kind))) {
    const mine = refs.filter((r) => r.kind === kind).map((r) => itemOf(scene, r));
    const all = selectKind(scene, kind);
    const key = kind === "bar" ? "designation" : kind === "template" ? "template" : null;
    if (key === null) out.push(...all);
    else {
      const values = new Set(mine.map((i) => String(i?.[key])));
      out.push(...all.filter((r) => values.has(String(itemOf(scene, r)?.[key]))));
    }
  }
  return normalise(scene, out);
}

// The templates an edit of `refs` would break (the template of each picked part).
export function templatesBroken(scene, refs) {
  const ids = new Set();
  for (const r of refs) {
    if (r.kind === "template") continue;
    const t = templateOwning(scene, r.id);
    if (t) ids.add(idOf(t));
  }
  return [...ids];
}

// The drawn parts of a template (its bars, faces, hoops, crossties ...), not its points.
export function templateParts(scene, templateId) {
  const t = list(scene, "templates").find((i) => idOf(i) === templateId);
  const kids = new Set(Array.isArray(t?.child_ids) ? t.child_ids.map(Number) : []);
  return ["bar", "face", "hoop", "crosstie", "leg", "circular", "cover"].flatMap((kind) => selectKind(scene, kind).filter((r) => kids.has(r.id)));
}

// The entity ids an op acts on: a template selected whole stands for its drawn parts (once it is
// exploded in the same transaction).
export function opIds(scene, refs) {
  const ids = [];
  for (const r of refs) {
    if (r.kind === "template") ids.push(...templateParts(scene, r.id).map((p) => p.id));
    else ids.push(r.id);
  }
  return [...new Set(ids)];
}

// The whole section: a template as one unit, the free objects one by one.
export function wholeSectionRefs(scene) {
  const templates = list(scene, "templates").map((t) => ({ id: idOf(t), kind: "template" }));
  return normalise(scene, [...templates, ...shapesOf(scene).map((s) => s.ref)]);
}

// --- grips ---------------------------------------------------------------------------------------

export const barCentre = (scene, id) => {
  const b = list(scene, "bars").find((i) => idOf(i) === id);
  return b ? xy(b.centre_mm ?? [b.x_mm, b.y_mm]) : null;
};

// A grip: `{owner, at, moves, what, index}`. `bar` and `vertex` (a face's corner) move `moves` by
// Translate; `hoop-corner` (the bar at corner `index`), `hoop-mid` (the leg after it) and
// `tie-end` (end `index`) re-route a hoop or crosstie through the bar they are dropped on.
export function gripsOf(scene, refs) {
  const grips = [];
  const points = list(scene, "points");
  const barPoints = new Set(list(scene, "bars").map((b) => Number(b.point_id)));
  const pointAt = (p) => {
    const found = points.find((q) => !barPoints.has(idOf(q)) && Math.abs(Number(q.x_mm) - p[0]) < 1e-6 && Math.abs(Number(q.y_mm) - p[1]) < 1e-6);
    return found ? idOf(found) : null;
  };
  for (const ref of refs) {
    const item = itemOf(scene, ref);
    if (item === null) continue;
    if (ref.kind === "bar") {
      const c = xy(item.centre_mm ?? [item.x_mm, item.y_mm]);
      if (c) grips.push({ owner: ref, at: c, moves: [ref.id], what: "bar" });
    } else if (ref.kind === "face") {
      const named = Array.isArray(item.point_ids) ? item.point_ids.map(Number) : null;
      const ring = ringOf(item.outer_mm ?? item.ring_mm ?? item.boundary?.ring_mm);
      if (!ring) continue;
      ring.forEach((p, i) => {
        const id = named && named.length === ring.length ? named[i] : pointAt(p);
        if (id !== null && Number.isFinite(id)) grips.push({ owner: ref, at: p, moves: [id], what: "vertex" });
      });
    } else if (ref.kind === "hoop") {
      const at = (Array.isArray(item.bar_ids) ? item.bar_ids.map(Number) : []).map((b) => barCentre(scene, b));
      if (at.some((p) => p === null)) continue;
      at.forEach((p, i) => {
        grips.push({ owner: ref, at: p, moves: [], what: "hoop-corner", index: i });
        const q = at[(i + 1) % at.length];
        grips.push({ owner: ref, at: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], moves: [], what: "hoop-mid", index: i });
      });
    } else if (ref.kind === "crosstie") {
      [item.bar_a_id, item.bar_b_id].forEach((b, i) => {
        const p = barCentre(scene, Number(b));
        if (p) grips.push({ owner: ref, at: p, moves: [], what: "tie-end", index: i });
      });
    }
  }
  return grips;
}

// The grip under the screen point (a square of `half` px), or null.
export function gripAt(grips, sp, view, half = 6) {
  let best = null, bestD = Infinity;
  for (const g of grips) {
    const s = view.worldToScreen(g.at);
    const d = Math.max(Math.abs(s[0] - sp[0]), Math.abs(s[1] - sp[1]));
    if (d <= half && d < bestD) { best = g; bestD = d; }
  }
  return best;
}

// The point a grip goes to without the object snap resolver: the grid, then ortho from the grip.
export function gripTarget(from, cursor, opts) {
  let p = [cursor[0], cursor[1]];
  if (opts.snap && opts.step > 0) p = [Math.round(p[0] / opts.step) * opts.step, Math.round(p[1] / opts.step) * opts.step];
  if (opts.ortho) p = Math.abs(p[0] - from[0]) >= Math.abs(p[1] - from[1]) ? [p[0], from[1]] : [from[0], p[1]];
  return p;
}

// --- what a Delete removes ------------------------------------------------------------------------

// A Delete of the selection, planned so it removes what was picked and names what else goes.
// apeCAD's `Delete` (ADR 0029) removes the named entities with everything that references them:
// a bar takes the hoops it is a corner of and the crossties anchored on it; a face its wall legs
// and its cover guide. Sent with `keep_parts` (ADR 0029 Errata 1), the bars a deleted hoop or
// crosstie holds stay, by id. `{ids, also, kept}`: the op's ids; what goes though not picked (the
// DELETE_DEPENDENTS confirm names it); the bars a deleted tie held that stay.
export function erasePlan(scene, refs) {
  const ids = [...new Set(refs.map((r) => r.id))];
  const meant = new Set(ids);
  for (const r of refs) if (r.kind === "template") for (const p of templateParts(scene, r.id)) meant.add(p.id);
  const hoops = list(scene, "hoops"), ties = list(scene, "crossties");
  const holds = (t) => (Array.isArray(t.bar_ids) ? t.bar_ids.map(Number) : [Number(t.bar_a_id), Number(t.bar_b_id)].filter(Number.isFinite));
  const named = new Set(meant), also = [];
  const grow = (item, kind, refsTo) => {
    const id = idOf(item);
    if (named.has(id) || !refsTo.some((x) => named.has(x))) return false;
    named.add(id);
    also.push({ id, kind });
    return true;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const h of hoops) changed = grow(h, "hoop", holds(h)) || changed;
    for (const t of ties) changed = grow(t, "crosstie", holds(t)) || changed;
    for (const l of list(scene, "wall_legs")) changed = grow(l, "leg", [Number(l.face_id)]) || changed;
    for (const g of list(scene, "cover_guides")) changed = grow(g, "cover", [Number(g.face_id)]) || changed;
  }
  const held = new Set([...hoops, ...ties].filter((t) => !named.has(idOf(t))).flatMap(holds));
  const lost = new Set();
  // Only a tie that was itself picked takes its parts; one that dies because it lost a bar does not.
  for (const t of [...hoops, ...ties]) if (meant.has(idOf(t))) for (const b of holds(t)) if (!named.has(b) && !held.has(b)) lost.add(b);
  const kept = list(scene, "bars").map(idOf).filter((id) => lost.has(id)).map((id) => ({ id, kind: "bar" }));
  return { ids, also, kept };
}

// The bars a hoop or crosstie wraps.
export function tieBars(scene, ref) {
  const t = itemOf(scene, ref);
  if (t === null) return [];
  return ref.kind === "hoop" ? (Array.isArray(t.bar_ids) ? t.bar_ids.map(Number) : []) : [Number(t.bar_a_id), Number(t.bar_b_id)];
}

// The bar whose disc holds the world point (or within `tol` mm of its edge), nearest first.
export function barAt(scene, p, tol = 0) {
  let best = null, bestD = Infinity;
  for (const b of list(scene, "bars")) {
    const c = xy(b.centre_mm ?? [b.x_mm, b.y_mm]);
    if (c === null) continue;
    const d = Math.hypot(c[0] - p[0], c[1] - p[1]);
    if (d <= (Number(b.diameter_mm) || 16) / 2 + tol && d < bestD) { best = idOf(b); bestD = d; }
  }
  return best;
}

// --- words ---------------------------------------------------------------------------------------

const KIND_WORDS = {
  bar: ["bar", "bars"], face: ["face", "faces"], hoop: ["hoop", "hoops"], crosstie: ["crosstie", "crossties"],
  leg: ["wall leg", "wall legs"], circular: ["spiral or circular hoop", "spirals or circular hoops"],
  cover: ["cover guide", "cover guides"], template: ["template", "templates"],
  xline: ["construction line", "construction lines"], dimension: ["dimension", "dimensions"],
};
export const kindWord = (kind, n = 1) => (KIND_WORDS[kind] ?? [kind, kind])[n === 1 ? 0 : 1];

// One line naming an entity in the client's length unit: `Bar Ø20`, `Hoop Ø12 at 70 mm`.
export function itemLabel(scene, ref, unit = "mm") {
  const item = itemOf(scene, ref);
  const L = (mm) => `${unit === "mm" ? String(Math.round(Number(mm) * 100) / 100) : lengthText(Number(mm), unit)} ${unit}`;
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  if (item === null) return cap(kindWord(ref.kind));
  switch (ref.kind) {
    case "bar": return `Bar ${item.designation}`;
    case "hoop": return `Hoop ${item.designation} at ${L(item.spacing_mm)}`;
    case "crosstie": return `Crosstie ${item.designation} at ${L(item.spacing_mm)}`;
    case "face": {
      const role = String(item.role ?? "concrete");
      return `${role === "solid" ? "Concrete" : cap(role)} face${item.material ? ` ${item.material}` : ""}`;
    }
    case "leg": return `Wall leg, t = ${L(item.thickness_mm)}`;
    case "circular": return `${item.kind === "spiral" ? "Spiral" : "Circular hoop"} ${item.designation}`;
    case "cover": return `Cover guide, ${L(item.cover_mm)} cover`;
    case "template": return `Template: ${String(item.template).replace(/_/g, " ")}`;
    case "xline": case "dimension": return annotationLabel(scene, ref, unit);
    default: return cap(kindWord(ref.kind));
  }
}

// What a Delete also takes, in words: "the hoop that wraps it", "2 crossties anchored on them".
export function alsoWords(also, plural) {
  const it = plural ? "them" : "it";
  const n = (kind) => also.filter((r) => r.kind === kind).length;
  const phrase = (k, one, many, tail) => (k === 0 ? "" : `${k === 1 ? one : `${k} ${many}`} ${tail}`);
  const parts = [
    phrase(n("hoop"), "the hoop", "hoops", `that ${n("hoop") === 1 ? "wraps" : "wrap"} ${it}`),
    phrase(n("crosstie"), "the crosstie", "crossties", `anchored on ${it}`),
    phrase(n("leg"), "the wall leg", "wall legs", `on ${it}`),
    n("cover") === 0 ? "" : plural ? `their cover guide${n("cover") === 1 ? "" : "s"}` : "its cover guide",
  ].filter(Boolean);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
