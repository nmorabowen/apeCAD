// Queries over the drawn objects (client API 5 feature "query"; ADR 0043 Errata 7, Proposed
// (prototype)): what `selectBy({where | similar | invert | previous | related})`, `query` and
// `queryFields` answer. The properties of each kind are read from the scene apeCAD sent, never
// guessed by a host: a bar's size, steel (null = the section's default bar steel), role and
// whether it is tied, a tie's size, spacing and hooks, a face's role and material, the template
// an object belongs to, its layer. Lengths are mm. Pure: no DOM, no module-scope state.
//
// A bar's role: `corner` (a corner seat of a hoop: in its `bar_ids`), `intermediate` (inside a
// hoop or a circular tie, not a corner), `web` (in neither, inside a wall leg), `free`. `tied`:
// a hoop's corner, a crosstie's end, or inside a circular tie (a spiral holds every bar it wraps).

import { refPasses } from "./select-filter.js";
import { itemOf, normalise, pointInPolygon, sameRef, SELECT_KINDS, selectKind, templateOwning, templateParts } from "./selection.js";

const idOf = (item) => Number(item?.entity_id ?? item?.id);
const list = (scene, key) => (scene && Array.isArray(scene[key]) ? scene[key] : []);
const xy = (p) => (Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])) ? [Number(p[0]), Number(p[1])] : null);
const show = (v) => {
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
};

// kind -> prop -> type. `length` is mm; `face` is a face id. A property a kind lacks excludes it.
const TIE = { size: "text", spacing_mm: "length", hooks: "text", template: "text", layer: "text" };
export const KIND_PROPS = Object.freeze({
  bar: { size: "text", material: "text", role: "text", tied: "bool", template: "text", x_mm: "length", y_mm: "length", inside: "face", layer: "text" },
  hoop: TIE, crosstie: TIE,
  circular: { size: "text", spacing_mm: "length", template: "text", layer: "text" },
  face: { role: "text", material: "text", template: "text", layer: "text" },
  leg: { template: "text", layer: "text" }, cover: { template: "text", layer: "text" },
  xline: { layer: "text" }, dimension: { layer: "text" },
  template: { template: "text" },
});
const ALL_PROPS = new Set(Object.values(KIND_PROPS).flatMap((p) => Object.keys(p)));
export const QUERY_OPS = Object.freeze(["=", "!=", "<", "<=", ">", ">=", "in", "between"]);
export const SELECT_MODES = Object.freeze(["replace", "add", "remove"]);
// Select similar's options -> the property each compares (the kind always matches).
export const SIMILAR_MATCH = Object.freeze({ size: "size", material: "material", layer: "layer", template: "template", spacing: "spacing_mm", hooks: "hooks", role: "role" });
export const RELATED = Object.freeze(["held", "holding", "template"]);

// --- what the scene says about bars --------------------------------------------------------------

const barCentre = (b) => xy(b.centre_mm ?? [b.x_mm, b.y_mm]);
const inCircle = (p, t) => {
  const c = xy(t.center_mm), r = Number(t.centerline_radius_mm);
  return c !== null && r > 0 && Math.hypot(p[0] - c[0], p[1] - c[1]) < r;
};
const hoopRing = (h) => (h.display_ring_mm ?? h.ring_mm ?? []).map(xy).filter((p) => p !== null);
const legRing = (l) => {
  if (Array.isArray(l.outline_mm) && l.outline_mm.length >= 3) return l.outline_mm.map(xy).filter((p) => p !== null);
  const a = xy(l.axis_start_mm ?? l.start_mm), b = xy(l.axis_end_mm ?? l.end_mm), t = Number(l.thickness_mm);
  if (!a || !b || !(t > 0)) return [];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (-(b[1] - a[1]) / len) * (t / 2), ny = ((b[0] - a[0]) / len) * (t / 2);
  return [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]];
};

// Each face as `{id, outer, holes}` (a loop is `{ring}` or `{centre, radius}`).
function faceLoops(scene) {
  const loop = (b) => {
    if (b?.kind === "circle") { const c = xy(b.center_mm), r = Number(b.radius_mm); return c && r > 0 ? { centre: c, radius: r } : null; }
    const ring = (b?.ring_mm ?? []).map(xy);
    return ring.length >= 3 && ring.every((p) => p) ? { ring } : null;
  };
  const out = [];
  for (const f of list(scene, "concrete_faces")) {
    const outer = loop({ ring_mm: f.outer_mm ?? f.ring_mm });
    if (outer) out.push({ id: idOf(f), outer, holes: (f.openings_mm ?? []).map((r) => loop({ ring_mm: r })).filter(Boolean) });
  }
  for (const f of list(scene, "section_faces")) {
    const outer = loop(f.boundary);
    if (outer) out.push({ id: idOf(f), outer, holes: (f.holes ?? []).map(loop).filter(Boolean) });
  }
  return out;
}
const inLoop = (p, l) => (l.ring ? pointInPolygon(p, l.ring) : Math.hypot(p[0] - l.centre[0], p[1] - l.centre[1]) < l.radius);

// Bar id -> {role, tied, inside: [face ids]}, for the whole scene at once.
export function barIndex(scene) {
  const corners = new Set(list(scene, "hoops").flatMap((h) => (Array.isArray(h.bar_ids) ? h.bar_ids.map(Number) : [])));
  const tieEnds = new Set(list(scene, "crossties").flatMap((t) => [Number(t.bar_a_id), Number(t.bar_b_id)]));
  const hoops = list(scene, "hoops").map(hoopRing).filter((r) => r.length >= 3);
  const circles = list(scene, "circular_ties"), legs = list(scene, "wall_legs").map(legRing).filter((r) => r.length >= 3);
  const faces = faceLoops(scene);
  const out = new Map();
  for (const b of list(scene, "bars")) {
    const id = idOf(b), p = barCentre(b);
    if (p === null) continue;
    const wrapped = circles.some((t) => inCircle(p, t));
    let role = "free";
    if (corners.has(id)) role = "corner";
    else if (wrapped || hoops.some((r) => pointInPolygon(p, r))) role = "intermediate";
    else if (legs.some((r) => pointInPolygon(p, r))) role = "web";
    const inside = faces.filter((f) => inLoop(p, f.outer) && !f.holes.some((h) => inLoop(p, h))).map((f) => f.id);
    out.set(id, { role, tied: corners.has(id) || tieEnds.has(id) || wrapped, inside, at: p });
  }
  return out;
}

// --- the properties of one object --------------------------------------------------------------

const LAYER = { bar: "bar", hoop: "hoop", crosstie: "crosstie", circular: "circular-tie", leg: "leg", cover: "cover", xline: "xline", dimension: "dimension" };

// `{prop: value}` for the properties the ref's kind has; null when the object is gone.
export function propsOf(scene, ref, bars = barIndex(scene)) {
  const item = itemOf(scene, ref);
  if (item === null) return null;
  const owner = ref.kind === "template" ? item : templateOwning(scene, ref.id);
  const template = owner ? String(owner.template) : null;
  const size = item.designation ?? item.size ?? null;
  switch (ref.kind) {
    case "bar": {
      const b = bars.get(ref.id);
      return { size, material: item.material ?? null, role: b?.role ?? "free", tied: b?.tied ?? false, template, x_mm: b?.at[0] ?? null, y_mm: b?.at[1] ?? null, inside: b?.inside ?? [], layer: "bar" };
    }
    case "hoop": case "crosstie":
      return { size, spacing_mm: Number(item.spacing_mm), hooks: item.hooks == null ? null : String(item.hooks), template, layer: LAYER[ref.kind] };
    case "circular":
      return { size, spacing_mm: Number(item.pitch_mm ?? item.spacing_mm), template, layer: "circular-tie" };
    case "face": {
      const role = String(item.role ?? "concrete");
      return { role: role === "void" ? "opening" : "outline", material: item.material ?? null, template, layer: role === "steel" || role === "void" ? role : "concrete" };
    }
    case "template": return { template };
    case "leg": case "cover": return { template, layer: LAYER[ref.kind] };
    default: return { layer: LAYER[ref.kind] ?? null };
  }
}

// --- where ---------------------------------------------------------------------------------------

const near = (a, b) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-6;
const same = (a, b) => near(a, b) || a === b;

function test1(v, op, value) {
  if (Array.isArray(v)) { // `inside`: the faces that hold the bar
    if (op === "=") return v.some((x) => same(x, value));
    if (op === "!=") return !v.some((x) => same(x, value));
    if (op === "in") return v.some((x) => value.some((y) => same(x, y)));
    return false;
  }
  switch (op) {
    case "=": return same(v, value);
    case "!=": return !same(v, value);
    case "in": return value.some((y) => same(v, y));
    case "between": return typeof v === "number" && v >= value[0] - 1e-6 && v <= value[1] + 1e-6;
    default: {
      if (typeof v !== "number") return false;
      if (op === "<") return v < value - 1e-6;
      if (op === "<=") return v <= value + 1e-6;
      if (op === ">") return v > value + 1e-6;
      return v >= value - 1e-6;
    }
  }
}

// A checked `where`: `{kinds, all: [{prop, op, value}]}`; refused by name.
export function checkWhere(where, who = "selectBy") {
  const fail = (m) => { throw new Error(`APECADSection.${who}: ${m}`); };
  if (!where || typeof where !== "object" || Array.isArray(where)) fail(`where must be {kinds?, all: [{prop, op, value}]}, not ${show(where)}`);
  const unknown = Object.keys(where).find((k) => k !== "kinds" && k !== "all");
  if (unknown) fail(`unknown where key ${show(unknown)}, expected kinds or all`);
  let kinds = null;
  if (where.kinds !== undefined) {
    if (!Array.isArray(where.kinds) || where.kinds.some((k) => !SELECT_KINDS.includes(k))) fail(`where.kinds must list kinds from ${SELECT_KINDS.join(", ")}, not ${show(where.kinds)}`);
    kinds = SELECT_KINDS.filter((k) => where.kinds.includes(k));
  }
  const rows = where.all ?? [];
  if (!Array.isArray(rows)) fail(`where.all must be a list of {prop, op, value}, not ${show(rows)}`);
  for (const r of rows) {
    if (!r || typeof r !== "object" || !ALL_PROPS.has(r.prop)) fail(`unknown property ${show(r?.prop)}, expected one of ${[...ALL_PROPS].join(", ")}`);
    if (!QUERY_OPS.includes(r.op)) fail(`unknown operator ${show(r.op)} for ${r.prop}, expected one of ${QUERY_OPS.join(" ")}`);
    if (r.op === "in" && !Array.isArray(r.value)) fail(`${r.prop} in takes a list of values, not ${show(r.value)}`);
    if (r.op === "between" && !(Array.isArray(r.value) && r.value.length === 2 && r.value.every((x) => typeof x === "number"))) fail(`${r.prop} between takes [low, high] numbers, not ${show(r.value)}`);
    if (["<", "<=", ">", ">="].includes(r.op) && typeof r.value !== "number") fail(`${r.prop} ${r.op} takes a number, not ${show(r.value)}`);
  }
  return { kinds, all: rows.map((r) => ({ prop: r.prop, op: r.op, value: r.value })) };
}

// The objects a checked `where` takes, kind by kind (a template only when `kinds` names it).
export function whereRefs(scene, where) {
  const kinds = (where.kinds ?? SELECT_KINDS.filter((k) => k !== "template"))
    .filter((k) => where.all.every((r) => Object.hasOwn(KIND_PROPS[k], r.prop)));
  const bars = barIndex(scene), out = [];
  for (const kind of kinds) {
    for (const ref of selectKind(scene, kind)) {
      const p = propsOf(scene, ref, bars);
      if (p !== null && where.all.every((r) => test1(p[r.prop], r.op, r.value))) out.push(ref);
    }
  }
  return normalise(scene, out);
}

// `query(where)`: read-only, the same objects `selectBy({where})` takes.
export function queryAnswer(scene, where) {
  const refs = whereRefs(scene, checkWhere(where, "query"));
  const by_kind = {};
  for (const r of refs) by_kind[r.kind] = (by_kind[r.kind] ?? 0) + 1;
  return { ids: refs.map((r) => r.id), count: refs.length, by_kind };
}

// `queryFields(kind)`: each property of the kind, its type and the values the scene holds, with
// how many objects have each (a Quick select dialog's choices).
export function queryFields(scene, kind) {
  if (!Object.hasOwn(KIND_PROPS, kind)) throw new Error(`APECADSection.queryFields: unknown kind ${show(kind)}, expected one of ${SELECT_KINDS.join(", ")}`);
  const bars = barIndex(scene);
  const props = selectKind(scene, kind).map((r) => propsOf(scene, r, bars)).filter((p) => p !== null);
  const order = (a, b) => (a === null ? -1 : b === null ? 1 : typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)));
  return Object.entries(KIND_PROPS[kind]).map(([prop, type]) => {
    const counts = new Map();
    for (const p of props) for (const v of Array.isArray(p[prop]) ? p[prop] : [p[prop]]) counts.set(v, (counts.get(v) ?? 0) + 1);
    return { prop, type, values: [...counts.keys()].sort(order).map((value) => ({ value, count: counts.get(value) })) };
  });
}

// --- similar, invert, related, and the modes ----------------------------------------------------

export function checkMatch(match) {
  if (match === undefined) return null;
  const names = Object.keys(SIMILAR_MATCH);
  if (!Array.isArray(match) || match.some((m) => !names.includes(m))) throw new Error(`APECADSection.selectBy: similar's match must list ${names.join(", ")}, not ${show(match)}`);
  return [...new Set(match)];
}

// Select similar: of each selected kind, the objects (that pass the filter `layers`) whose
// matched properties equal one selected object's. Without `match`, the answer as it was: bars of
// the same size, templates of the same kind, every object of the other kinds.
export function similarRefs(scene, refs, match, layers) {
  const bars = barIndex(scene), out = [];
  for (const kind of new Set(refs.map((r) => r.kind))) {
    const keys = (match ?? (kind === "bar" ? ["size"] : kind === "template" ? ["template"] : []))
      .map((m) => SIMILAR_MATCH[m]).filter((p) => Object.hasOwn(KIND_PROPS[kind] ?? {}, p));
    const sig = (p) => JSON.stringify(keys.map((k) => p?.[k] ?? null));
    const want = new Set(refs.filter((r) => r.kind === kind).map((r) => sig(propsOf(scene, r, bars))));
    out.push(...selectKind(scene, kind).filter((r) => refPasses(scene, layers, r) && want.has(sig(propsOf(scene, r, bars)))));
  }
  return normalise(scene, out);
}

// The selection's objects one by one (a template stands for its drawn parts).
const expanded = (scene, refs) => refs.flatMap((r) => (r.kind === "template" ? [r, ...templateParts(scene, r.id)] : [r]));

// Invert: everything pickable (`pickable` refs, the filter applied) but what is selected.
export function invertRefs(scene, refs, pickable) {
  const mine = expanded(scene, refs);
  return normalise(scene, pickable.filter((p) => !mine.some((r) => sameRef(r, p))));
}

// Related: `held` the bars the selected ties hold; `holding` the ties that hold the selected
// bars; `template` every drawn part of the selected objects' templates. The filter does not apply.
export function relatedRefs(scene, refs, how) {
  if (!RELATED.includes(how)) throw new Error(`APECADSection.selectBy: related must be one of ${RELATED.join(", ")}, not ${show(how)}`);
  const bars = list(scene, "bars");
  const holds = (kind, t) => {
    if (kind === "hoop") return Array.isArray(t.bar_ids) ? t.bar_ids.map(Number) : [];
    if (kind === "crosstie") return [Number(t.bar_a_id), Number(t.bar_b_id)];
    return bars.filter((b) => { const p = barCentre(b); return p !== null && inCircle(p, t); }).map(idOf);
  };
  const ties = ["hoop", "crosstie", "circular"];
  if (how === "held") {
    const ids = new Set(refs.filter((r) => ties.includes(r.kind)).flatMap((r) => { const t = itemOf(scene, r); return t ? holds(r.kind, t) : []; }));
    return selectKind(scene, "bar").filter((r) => ids.has(r.id));
  }
  if (how === "holding") {
    const mine = new Set(refs.filter((r) => r.kind === "bar").map((r) => r.id));
    return normalise(scene, ties.flatMap((kind) => selectKind(scene, kind).filter((r) => holds(kind, itemOf(scene, r)).some((b) => mine.has(b)))));
  }
  const templates = new Set(refs.map((r) => (r.kind === "template" ? r.id : idOf(templateOwning(scene, r.id)))).filter(Number.isFinite));
  return normalise(scene, [...templates].flatMap((t) => templateParts(scene, t)));
}

export function checkMode(mode) {
  if (mode === undefined) return "replace";
  if (!SELECT_MODES.includes(mode)) throw new Error(`APECADSection.selectBy: mode must be one of ${SELECT_MODES.join(", ")}, not ${show(mode)}`);
  return mode;
}

// The selection after a form found `found`: replace, add (union) or remove (difference).
export function combine(scene, current, found, mode) {
  if (mode === "add") return normalise(scene, [...current, ...found]);
  if (mode === "remove") return current.filter((r) => !found.some((f) => sameRef(f, r)));
  return normalise(scene, found);
}
