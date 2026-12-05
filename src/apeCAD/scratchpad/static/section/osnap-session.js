// The section client's object snap state (client API 5 feature "osnap"; ADR 0043 Errata 1,
// Proposed (prototype)): the running modes and F3, polar tracking and its increment, object snap
// tracking and its acquired points, the one-shot override, a host's `getPoint`, and the cursor
// each tool's point comes from (`osnap.js::resolvePoint`). Every tool resolves its points here
// once a host sets `osnap`, `polar` or `otrack` (or asks `getPoint`); before that the client
// snaps as API 4 (`drafting.js::cursorPoint`), byte for byte. No DOM, no module-scope state.

import { snapLines } from "./annotate.js";
import { closesOnFirst, takesOrtho } from "./drafting.js";
import { lengthText, parseInput, parseLengthMm, SNAP_PX } from "./input-parse.js";
import { DEFAULT_OSNAP_MODES, dist, geometryOf, OSNAP_MODE_NAMES, overrideOf, resolvePoint, snapLabel } from "./osnap.js";
import { barDiameterMm } from "./transport.js";

export const AID_KEYS = Object.freeze(["osnap", "polar", "otrack"]);
// AutoCAD's keys: F3 running object snap, F10 polar tracking, F11 object snap tracking.
export const AID_F_KEYS = Object.freeze({ F3: "osnap", F10: "polar", F11: "otrack" });
export const ACQUIRE_MS = 450;
// The tools whose point is a bar's seat: a cover guide's corner holds the cursor, at the bar's size.
const SEATING = new Set(["bar", "bar-row", "hoop", "crosstie"]);
const MAX_ACQUIRED = 7;

const show = (value) => {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};
const isPt = (p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v));
const bad = (where, text) => new Error(`APECADSection: ${where} ${text}`);

function checkKeys(value, keys, where) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw bad(where, `${show(value)} is not an object of ${keys.join(", ")}`);
  for (const k of Object.keys(value)) if (!keys.includes(k)) throw bad(where, `has no key "${k}", expected ${keys.join(", ")}`);
}
const checkBool = (v, where) => { if (v !== undefined && typeof v !== "boolean") throw bad(where, `must be true or false, not ${show(v)}`); };

// The `osnap`, `polar` and `otrack` keys of a `drafting` object or `setDrafting` patch, checked
// and refused by name; {} when it has none. Ortho and polar together on is refused.
export function aidsPatch(value, where = "drafting") {
  if (value === undefined || value === null || typeof value !== "object") return {};
  const out = {};
  if (value.osnap !== undefined) {
    const o = value.osnap;
    checkKeys(o, ["on", "modes"], `${where}.osnap`);
    checkBool(o.on, `${where}.osnap.on`);
    if (o.modes !== undefined && (!Array.isArray(o.modes) || o.modes.some((m) => !OSNAP_MODE_NAMES.includes(m)))) {
      throw bad(`${where}.osnap.modes`, `${show(o.modes)} is not a list of ${OSNAP_MODE_NAMES.join(", ")}`);
    }
    out.osnap = { ...o, ...(o.modes ? { modes: [...new Set(o.modes)] } : {}) };
  }
  if (value.polar !== undefined) {
    const p = value.polar;
    checkKeys(p, ["on", "incrementDeg"], `${where}.polar`);
    checkBool(p.on, `${where}.polar.on`);
    if (p.incrementDeg !== undefined && !(typeof p.incrementDeg === "number" && p.incrementDeg > 0 && p.incrementDeg <= 90)) {
      throw bad(`${where}.polar.incrementDeg`, `must be an angle in degrees greater than 0 and at most 90, not ${show(p.incrementDeg)}`);
    }
    out.polar = { ...p };
  }
  if (value.otrack !== undefined) { checkBool(value.otrack, `${where}.otrack`); out.otrack = value.otrack; }
  if (value.ortho === true && out.polar?.on === true) throw bad(where, "turns ortho and polar tracking on together; they exclude each other (AutoCAD's rule)");
  return out;
}

// ctx: {view, scene(), params, tool(), pts(), unit, tell(text, level, code), redraw(), barR(), noFrom()}.
export function createOsnap(ctx) {
  const aids = { osnap: { on: true, modes: [...DEFAULT_OSNAP_MODES] }, polar: { on: false, incrementDeg: 45 }, otrack: false };
  let on = false, override = null, acquired = [], held = null, pending = null, asked = null, cache = null, last = null;

  // The scene's construction lines are snapped to (feature "annotations": document entities).
  // A bar being placed (Bar, Bar row, a hoop or crosstie by points) seats on the cover guide at
  // its own size, with the hoop's tie for a hoop or crosstie (`osnap.js::seatRing`).
  const seatOf = (tool) => {
    if (!SEATING.has(tool)) return null;
    const p = ctx.params;
    return { barD: barDiameterMm(p.designation), tieD: tool === "hoop" || tool === "crosstie" ? barDiameterMm(p.hoop_designation) : null };
  };
  const geometry = (tool = null) => {
    const scene = ctx.scene(), seat = seatOf(tool), key = seat ? `${seat.barD}/${seat.tieD}` : "";
    if (!cache || cache.scene !== scene || cache.key !== key) cache = { scene, key, geo: geometryOf(scene, snapLines(scene), seat) };
    return cache.geo;
  };
  const stopAcquire = () => { if (pending) clearTimeout(pending.timer); pending = null; };

  // Set the aids from a checked patch (`aidsPatch`); ortho on turns polar off and polar on, ortho.
  function set(patch, params, orthoSet) {
    if (patch.osnap) aids.osnap = { ...aids.osnap, ...patch.osnap };
    if (patch.polar) aids.polar = { ...aids.polar, ...patch.polar };
    if (patch.otrack !== undefined) aids.otrack = patch.otrack;
    if (orthoSet === true) aids.polar = { ...aids.polar, on: false };
    if (patch.polar?.on === true) params.ortho = false;
    if (Object.keys(patch).length) on = true;
    if (!aids.otrack) { acquired = []; stopAcquire(); }
  }
  const drafting = (base) => (on ? { ...base, osnap: { on: aids.osnap.on, modes: [...aids.osnap.modes] }, polar: { ...aids.polar }, otrack: aids.otrack } : base);

  // The cursor at screen point `sp`, as the active tool (or a host's `getPoint`) takes it: the
  // shape of `cursorPoint`'s answer, plus the snap's mode and refs, guides, polar and a refusal.
  function resolve(sp) {
    const { view, params } = ctx, tool = ctx.tool(), pts = ctx.pts(), n = pts.length, raw = view.screenToWorld(sp);
    const asking = asked !== null || tool !== "select";
    if (!asked && n && closesOnFirst(tool, n)) {
      const fs = view.worldToScreen(pts[0]);
      if (Math.hypot(fs[0] - sp[0], fs[1] - sp[1]) <= SNAP_PX) return (last = { point: pts[0].slice(), raw, snapped: true, kind: "vertex", closes: true, id: null, target_id: null, edge_index: null, mode: null, refs: [], guides: [], polar: null, rejected: null, asking });
    }
    const from = asked ? asked.from : n && !ctx.noFrom?.() ? pts[n - 1] : null; // noFrom: a free point (a dimension line's location)
    const barR = asked ? asked.barR : ctx.barR?.() ?? (tool === "bar" || tool === "bar-row" ? barDiameterMm(params.designation) / 2 : null); // ctx.barR: a bar being stretched
    const grid = params.gridSnap ? params.gridStepMm : null;
    const r = resolvePoint({
      cursor: raw, scale: view.scale, geo: geometry(asked ? null : tool), osnap: asking && aids.osnap.on, modes: new Set(aids.osnap.modes), sticky: !asked && SEATING.has(tool),
      override: asking ? override : null, barR: asking ? barR : null, from: asking ? from : null, grid,
      ortho: asking && params.ortho && from !== null && (asked ? true : takesOrtho(tool, n)),
      polar: asking && aids.polar.on ? aids.polar.incrementDeg : null, track: asking && aids.otrack ? acquired.map((a) => a.point) : null,
    });
    const refs = r.snap?.refs ?? [], bar = refs.find((x) => x.kind === "bar"), face = refs.find((x) => x.kind === "face" || x.kind === "cover");
    const plain = !r.snap && !r.guides.length;
    last = {
      point: r.point, raw, snapped: Boolean(r.snap) || (plain && grid !== null), kind: r.snap ? (bar ? "bar" : r.snap.mode) : plain && grid !== null ? "grid" : null,
      id: bar?.id ?? null, target_id: face?.id ?? null, edge_index: face?.edge_index ?? null, closes: false,
      mode: r.snap?.mode ?? null, refs, guides: r.guides, polar: r.polar, rejected: r.rejected, asking,
    };
    acquire(last);
    return last;
  }

  // Object snap tracking: a snap point hovered ~half a second is acquired (again: released).
  // `held`: the point just toggled; it is not toggled again until the cursor leaves it.
  function acquire(s) {
    if (!aids.otrack || !s.asking || !s.mode) { stopAcquire(); held = null; return; }
    const at = s.point, mode = s.mode;
    if (held && dist(held, at) < 1e-9) return;
    held = null;
    if (pending && dist(pending.point, at) < 1e-9) return;
    stopAcquire();
    pending = {
      point: at,
      timer: setTimeout(() => {
        pending = null;
        if (!last?.mode || dist(last.point, at) > 1e-9) return;
        const i = acquired.findIndex((a) => dist(a.point, at) < 1e-9);
        if (i >= 0) acquired.splice(i, 1);
        else if (acquired.push({ point: at.slice(), mode }) > MAX_ACQUIRED) acquired.shift();
        held = at;
        ctx.tracked(); // the cursor is resolved again: its event and the paint carry the change
      }, ACQUIRE_MS),
    };
  }

  const len = (mm) => `${lengthText(mm, ctx.unit)} ${ctx.unit}`;
  const deg = (a) => `${Math.round(a * 100) / 100}°`;
  // What the tooltip beside the cursor reads: the snap's name, or polar's or tracking's distance
  // and angle in the length unit; "" when nothing is asked or nothing applies.
  function tip(s) {
    if (!s || !s.asking || s.closes) return "";
    if (s.mode) return snapLabel(s.mode);
    if (s.polar && s.guides.length === 1) return `Polar: ${len(s.polar.dist)} < ${deg(s.polar.angle)}`;
    return s.guides.map((g) => {
      const a = acquired.find((x) => dist(x.point, g.from) < 1e-9);
      return `${a ? snapLabel(a.mode) : "Polar"}: ${s.guides.length === 1 ? `${len(dist(g.from, s.point))} ` : ""}< ${deg(g.angle)}`;
    }).join(", ");
  }

  // The `cursor` event: {world, snap {mode, ids} or null, tracking or null, override, tip}.
  function payload(s) {
    if (!s) return { world: null, snap: null, tracking: null, override, tip: "" };
    const ids = [...new Set(s.refs.map((r) => r.id).filter((id) => id != null))];
    const tracking = s.asking && (s.guides.length || acquired.length)
      ? { guides: s.guides.map((g) => ({ from: g.from.slice(), angleDeg: g.angle })), polar: s.polar ? { angleDeg: s.polar.angle, distanceMm: s.polar.dist } : null, acquired: acquired.map((a) => ({ point: a.point.slice(), mode: a.mode })) }
      : null;
    return { world: s.point.slice(), snap: s.mode ? { mode: s.mode, ids } : null, tracking, override, tip: tip(s) };
  }

  const reset = () => { override = null; acquired = []; held = null; stopAcquire(); };
  const answer = (value) => { const a = asked; asked = null; a?.resolve(value); };
  const taken = (s, point, typed) => ({ point: point.slice(), raw: (s?.raw ?? point).slice(), snap: !typed && s?.mode ? { mode: s.mode, ids: [...new Set(s.refs.map((r) => r.id).filter((id) => id != null))] } : null, typed });

  // A click at the resolved `s`: true when it is handled here (an override that found nothing, a
  // bar on a hoop corner already holding one, or a host's `getPoint` answered).
  function click(s) {
    if (s.rejected) { ctx.tell(`No ${snapLabel(s.rejected).toLowerCase()} found here: the point is not taken`, "error", "OSNAP_NOT_FOUND"); return true; }
    const tool = ctx.tool();
    if ((tool === "bar" || tool === "bar-row") && !asked && s.mode === "hoopcorner" && s.id != null) {
      ctx.tell("A bar is already here: the hoop's corner bar sits in this corner", "error", "BAR_OCCUPIED");
      return true;
    }
    override = null;
    if (!asked) return false;
    answer(taken(s, s.point, false));
    return true;
  }

  // A typed line: an override (END, MID, ... HCO, HLE; NON clears it), a distance along a tracking
  // ray from an acquired point, or a host's `getPoint` answered. Null when the tool reads it.
  function overrideBy(text) {
    if (/^(non|none)$/i.test(text)) { override = null; ctx.tell("No object snap override for the next point", "info", "OSNAP_OVERRIDE"); return { done: true, override: null }; }
    const mode = overrideOf(text);
    if (mode === null) return null;
    override = mode;
    ctx.tell(`Snap to ${snapLabel(mode).toLowerCase()} for the next point`, "info", "OSNAP_OVERRIDE");
    return { done: true, override: mode };
  }

  function typed(raw, from) {
    const text = String(raw ?? "").trim();
    const named = overrideBy(text);
    if (named) return named;
    const base = asked ? asked.from : from, g = last?.guides ?? [];
    const length = /^[+-]?(\d+\.?\d*|\.\d+)\s*(mm|cm|m|in|ft)?$/i.test(text) ? parseLengthMm(text, ctx.unit) : NaN;
    if (Number.isFinite(length) && g.length === 1 && (!base || dist(g[0].from, base) > 1e-9)) {
      const a = (g[0].angle * Math.PI) / 180, point = [g[0].from[0] + Math.cos(a) * length, g[0].from[1] + Math.sin(a) * length];
      return asked ? (answer(taken(null, point, true)), { done: true }) : { point };
    }
    if (!asked) return null;
    const dir = base && last ? [last.point[0] - base[0], last.point[1] - base[1]] : null;
    const p = parseInput(text, base, dir, ctx.unit);
    if (p.kind !== "point") { ctx.tell(p.kind === "length" ? `${text}: give a base point first, or type x,y (${ctx.unit})` : p.message || `${text} is not a point`, "error", "UNREADABLE_INPUT"); return { done: true }; }
    override = null;
    answer(taken(null, p.point, true));
    return { done: true };
  }

  // A host asks for one point (AutoLISP's getpoint): the next click resolves it with the snaps,
  // polar and tracking of the tools; `from` the previous point; `barDiameterMm` offers the hoop seats.
  function getPoint(opts = {}) {
    if (opts === null || typeof opts !== "object" || Array.isArray(opts)) throw bad("getPoint", `takes {from, barDiameterMm}, not ${show(opts)}`);
    checkKeys(opts, ["from", "barDiameterMm"], "getPoint");
    if (opts.from !== undefined && opts.from !== null && !isPt(opts.from)) throw bad("getPoint.from", `must be [x_mm, y_mm], not ${show(opts.from)}`);
    const d = opts.barDiameterMm;
    if (d !== undefined && d !== null && !(typeof d === "number" && d > 0 && Number.isFinite(d))) throw bad("getPoint.barDiameterMm", `must be a diameter in mm greater than 0, not ${show(d)}`);
    answer(null);
    return new Promise((resolve) => { asked = { from: opts.from ? opts.from.slice() : null, barR: d ? d / 2 : null, resolve }; });
  }

  return {
    active: () => on || asked !== null, on: () => on, aids: () => aids, acquired: () => acquired, set, drafting, resolve, payload, tip,
    click, typed, getPoint, reset, given: (pt) => (asked ? (override = null, answer(taken(null, pt, true)), true) : false),
    taken: () => { override = null; }, asking: () => asked !== null, // a host's getPoint is pending
    // The patch an F-key toggle makes: F3 the running snap, F10 polar, F11 object snap tracking.
    toggled: (name) => (name === "osnap" ? { osnap: { on: !aids.osnap.on } } : name === "polar" ? { polar: { on: !aids.polar.on } } : { otrack: !aids.otrack }), cancelPoint: () => (asked ? (reset(), answer(null), true) : false),
    setOverride: (text) => { const r = overrideBy(String(text ?? "").trim()); return r ? r.override : undefined; }, dispose: () => { stopAcquire(); answer(null); },
  };
}
