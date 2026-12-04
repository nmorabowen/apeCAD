// The Construction layer's commands, AutoCAD's way (client API 5 feature "annotations"; ADR 0043
// Errata 3, ADR 0044, Proposed (prototype)): XLINE (a point and through points, or Hor, Ver,
// Ang, Offset), OFFSET (a distance or Through, a construction line or an edge, the side),
// DIST, MEASUREGEOM (Distance, Radius, Area), DIMLINEAR, DIMALIGNED, DIMRADIUS and
// DIMDIAMETER. Every point comes from the client's resolver (snaps, polar, tracking, ortho,
// typed `x,y`, `@dx,dy`, a distance); a dimension's end snapped to a bar centre or a point is
// anchored to it. Each line or dimension placed is ONE transaction (`ctx.commit(ops, label)`).
// Lengths read and written in the client's length unit. No DOM, no module-scope state.
//
// ctx: {scene(), view, unit, pts(), commit(ops, label), tell(text, level, code), end(ended),
//       tool(), snap()}

import {
  anchorAt, circleAt, circleDimensionOp, dimensionOp, dimText, distWords, lineToOffset, linearAxis,
  measure, offsetOp, ringArea, xlineOp,
} from "./annotate.js";
import { lengthText, parseLengthMm } from "./input-parse.js";

export const ANNOTATE_TOOLS = Object.freeze([
  ["xline", "Construction line"], ["offset", "Offset"], ["dist", "Distance"], ["measuregeom", "Measure"],
  ["dimlinear", "Linear dimension"], ["dimaligned", "Aligned dimension"], ["dimradius", "Radius dimension"], ["dimdiameter", "Diameter dimension"],
].map((t) => Object.freeze(t)));
const NAMES = Object.fromEntries(ANNOTATE_TOOLS);
export const isAnnotate = (tool) => Object.hasOwn(NAMES, tool);
const opt = (key, label) => Object.freeze({ key, label });
const XLINE_OPTIONS = [opt("h", "Hor"), opt("v", "Ver"), opt("a", "Ang"), opt("o", "Offset")];
const MEASURE_OPTIONS = [opt("d", "Distance"), opt("r", "Radius"), opt("a", "Area")];
const THROUGH = opt("t", "Through");
// The options a command takes, for `commands()`.
export const ANNOTATE_OPTIONS = Object.freeze({ xline: XLINE_OPTIONS, offset: [THROUGH], measuregeom: MEASURE_OPTIONS });
const DIM_KIND = { dimlinear: "linear", dimaligned: "aligned", dimradius: "radius", dimdiameter: "diameter" };
const APERTURE_PX = 10;

export function createAnnotate(ctx) {
  // mode: XLINE's h, v, a, o (or null); MEASUREGEOM's d, r, a. step: what the next input is.
  let mode = null, step = null, angle = 0, distance = 40, through = false, target = null, circle = null;
  const tool = () => ctx.tool(), u = () => ctx.unit;
  const L = (mm) => `${lengthText(mm, u())} ${u()}`;
  const say = (text, level = "info", code = null) => ctx.tell(text, level, code);
  const tol = () => APERTURE_PX / Math.max(ctx.view.scale, 1e-9);

  function start(name) {
    mode = name === "measuregeom" ? "d" : null;
    target = null; circle = null; through = false;
    step = name === "offset" ? "distance" : name === "dimradius" || name === "dimdiameter" ? "circle" : "point";
  }

  async function place(ops, label, done) {
    const res = await ctx.commit(ops, label);
    if (res?.ok) say(done, "info", "ANNOTATED");
    return res?.ok === true;
  }

  function prompt() {
    const t = tool(), name = NAMES[t], n = ctx.pts().length, unit = u();
    const P = (text, expects, options = []) => ({ text: `${name}: ${text}`, expects, options: options.map((o) => ({ ...o })) });
    if (step === "distance") return P(`Offset distance (${unit}) or [Through] <${through ? "Through" : L(distance)}>`, "length", [THROUGH]);
    if (step === "pick") return P("Select a construction line or an edge to offset", "pick");
    if (step === "side") return P(through ? "Through point" : "Point on the side to offset", "point");
    if (step === "angle") return P("Angle of the line, degrees <0>", "angle");
    if (step === "circle") return P(t === "measuregeom" ? "Select a bar, circle or spiral" : "Select a bar, circle or spiral to dimension", "pick");
    if (t === "xline") {
      if (mode === "h" || mode === "v" || mode === "a") return P(`Through point, or type x,y (${unit})`, "point");
      return n ? P(`Through point, or type @dx,dy (${unit})`, "point-or-distance") : P(`Specify a point or [Hor/Ver/Ang/Offset], or type x,y (${unit})`, "point", XLINE_OPTIONS);
    }
    if (t === "dist") return n ? P(`Specify second point, or type @dx,dy (${unit})`, "point-or-distance") : P(`Specify first point, or type x,y (${unit})`, "point");
    if (t === "measuregeom") {
      if (mode === "a") return P(n < 3 ? `Corner point ${n + 1}, or type x,y (${unit})` : `Corner point ${n + 1}, or press Enter for the area`, "point");
      return n ? P(`Specify second point, or type @dx,dy (${unit})`, "point-or-distance") : P(`Specify first point or [Distance/Radius/Area], or type x,y (${unit})`, "point", MEASURE_OPTIONS);
    }
    if (step === "at") return P("Dimension line location", "point");
    return n ? P(`Second extension line origin, or type @dx,dy (${unit})`, "point-or-distance") : P(`First extension line origin, or type x,y (${unit})`, "point");
  }

  // A point for the active command. True when it was this module's.
  async function point(pt) {
    const t = tool();
    if (!isAnnotate(t)) return false;
    const pts = ctx.pts(), snap = ctx.snap(), scene = ctx.scene();
    const here = snap && Math.hypot(snap.point[0] - pt[0], snap.point[1] - pt[1]) < 1e-9 ? snap : null;
    if (step === "pick") {
      target = lineToOffset(scene, here?.raw ?? pt, tol());
      if (!target) { say(`${NAMES[t]}: no construction line or edge there; click on one`, "error", "NOTHING_TO_OFFSET"); return true; }
      step = "side";
      return true;
    }
    if (step === "side") {
      await place([offsetOp(target, pt, through ? null : distance)], "Offset", through ? "Construction line placed through the point" : `Construction line placed at ${L(distance)}`);
      step = "pick"; target = null;
      return true;
    }
    if (step === "circle") {
      circle = circleAt(scene, here?.raw ?? pt, tol());
      if (!circle) { say(`${NAMES[t]}: no bar, circle or spiral there`, "error", "NOTHING_TO_MEASURE"); return true; }
      if (t === "measuregeom") { say(`Radius = ${L(circle.radius)}, Diameter = ${L(2 * circle.radius)}`, "info", "MEASURED"); ctx.end("finished"); return true; }
      step = "at";
      return true;
    }
    if (t === "xline") {
      if (mode === "h" || mode === "v") await place([xlineOp(mode === "h" ? "horizontal" : "vertical", pt)], "Construction line", "Construction line placed");
      else if (mode === "a") await place([xlineOp("angle", pt, { angle_deg: angle })], "Construction line", "Construction line placed");
      else if (!pts.length) pts.push(pt);
      else if (Math.hypot(pt[0] - pts[0][0], pt[1] - pts[0][1]) < 1e-9) say("Construction line: the through point is the first point; pick another", "error", "SAME_POINT");
      else await place([xlineOp("two_point", pts[0], { to_mm: [pt[0], pt[1]] })], "Construction line", "Construction line placed");
      return true;
    }
    if (t === "dist" || (t === "measuregeom" && mode === "d")) {
      if (!pts.length) { pts.push(pt); return true; }
      say(distWords(pts[0], pt, u()), "info", "MEASURED");
      ctx.end("finished");
      return true;
    }
    if (t === "measuregeom") { pts.push(pt); return true; } // Area: corners until Enter
    if (step === "at") {
      const kind = DIM_KIND[t];
      if (circle) await place([circleDimensionOp(kind, circle, pt)], NAMES[t], `Dimension text = ${kind === "radius" ? "R" : "Ø"} ${L(kind === "radius" ? circle.radius : 2 * circle.radius)}`);
      else {
        const [a, b] = pts, op = dimensionOp(kind, a.p, b.p, pt, [a.anchor, b.anchor]);
        await place([op], NAMES[t], `Dimension text = ${L(measure(kind, a.p, b.p, kind === "linear" ? linearAxis(a.p, b.p, pt) : null))}`);
      }
      ctx.end("finished");
      return true;
    }
    // A dimension's extension line origin, anchored to the bar or point it snapped to.
    const anchor = here ? anchorAt(scene, pt, here.refs ?? []) : null;
    pts.push(Object.assign(pt.slice(), { p: pt.slice(), anchor }));
    if (pts.length === 2) step = "at";
    return true;
  }

  // A typed line this module reads (an option, a distance, an angle); false: a point, read as usual.
  async function typed(raw) {
    const t = tool(), text = String(raw).trim().toLowerCase();
    if (!isAnnotate(t)) return false;
    if (step === "distance") {
      if (text === "t" || text === "through") { through = true; step = "pick"; return true; }
      const mm = parseLengthMm(text, u());
      if (Number.isFinite(mm) && mm > 0) { distance = mm; through = false; step = "pick"; return true; }
      say(`Offset: ${JSON.stringify(String(raw).trim())} is not a positive distance in ${u()}, or t for Through`, "error", "OFFSET_DISTANCE");
      return true;
    }
    if (step === "angle") {
      const m = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:°|deg)?$/.exec(text);
      if (m) { angle = Number(m[1]); mode = "a"; step = "point"; return true; }
      say(`Construction line: ${JSON.stringify(String(raw).trim())} is not an angle in degrees`, "error", "XLINE_ANGLE");
      return true;
    }
    if (t === "xline" && mode === null && !ctx.pts().length) {
      if (text === "h" || text === "hor") { mode = "h"; return true; }
      if (text === "v" || text === "ver") { mode = "v"; return true; }
      if (text === "a" || text === "ang") { step = "angle"; return true; }
      if (text === "o" || text === "offset") { mode = "o"; step = "distance"; return true; }
    }
    if (t === "measuregeom" && !ctx.pts().length && step === "point") {
      if (text === "r" || text === "radius") { mode = "r"; step = "circle"; return true; }
      if (text === "a" || text === "area") { mode = "a"; return true; }
      if (text === "d" || text === "distance") { mode = "d"; return true; }
    }
    return false;
  }

  // Enter, Space or right-click. True when this module handled it.
  async function finish() {
    const t = tool();
    if (!isAnnotate(t)) return false;
    if (step === "distance") { step = "pick"; return true; } // the default distance
    if (t === "measuregeom" && mode === "a" && ctx.pts().length >= 3) {
      const { area, perimeter } = ringArea(ctx.pts());
      const k = { mm: 1, cm: 10, m: 1000, in: 25.4 }[u()] ?? 1;
      say(`Area = ${lengthText(area / k / k, u())} ${u()}², Perimeter = ${L(perimeter)}`, "info", "MEASURED");
    }
    ctx.end("finished");
    return true;
  }

  // What the command shows at the cursor: {lines [{through, angle}], segs [[a, b]], dims [...]}.
  function preview(cursor) {
    const t = tool(), pts = ctx.pts();
    if (!isAnnotate(t) || !cursor) return null;
    if (step === "side" && target) {
      const op = offsetOp(target, cursor, through ? null : distance), d = [Math.cos((target.angle * Math.PI) / 180), Math.sin((target.angle * Math.PI) / 180)];
      const n = [-d[1], d[0]], s = (cursor[0] - target.through[0]) * n[0] + (cursor[1] - target.through[1]) * n[1];
      const k = op.distance_mm === null ? s : Math.sign(s || 1) * op.distance_mm;
      return { lines: [{ through: [target.through[0] + n[0] * k, target.through[1] + n[1] * k], angle: target.angle }] };
    }
    if (t === "xline") {
      if (mode === "h" || mode === "v" || mode === "a") return { lines: [{ through: cursor, angle: mode === "h" ? 0 : mode === "v" ? 90 : angle }] };
      if (pts.length) return { lines: [{ through: pts[0], angle: (Math.atan2(cursor[1] - pts[0][1], cursor[0] - pts[0][0]) * 180) / Math.PI }] };
      return null;
    }
    if (step === "at" && circle) {
      const op = circleDimensionOp(DIM_KIND[t], circle, cursor);
      return { dims: [{ kind: op.kind, a: op.a_mm, b: op.b_mm, at: cursor, value: measure(op.kind, op.a_mm, op.b_mm, null) }] };
    }
    if (step === "at" && pts.length === 2) {
      const kind = DIM_KIND[t], a = pts[0].p, b = pts[1].p, axis = kind === "linear" ? linearAxis(a, b, cursor) : null;
      return { dims: [{ kind, axis, a, b, at: cursor, value: measure(kind, a, b, axis) }] };
    }
    if (pts.length) return { segs: [...pts.slice(1).map((p, i) => [pts[i], p]), [pts[pts.length - 1], cursor]] };
    return null;
  }

  return { owns: isAnnotate, start, placing: () => step === "at", reset: () => { step = null; mode = null; target = null; circle = null; }, prompt, point, typed, finish, preview, dimText: (d) => dimText(d, u()) };
}
