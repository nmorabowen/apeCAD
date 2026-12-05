// The section client's modify commands and grips (client API 5 features "modify" and "grips";
// ADR 0043 Errata 2, Proposed (prototype)), AutoCAD's way: Move, Copy, Rotate, Mirror, Erase and
// Array act on the selection (noun-verb: picked first, it is not asked for again; else the
// command asks, a click or a box picks, Enter goes on), then ask for points with the usual
// snaps, ortho and typed `x,y`, `@dx,dy` or a distance toward the cursor; a grip's Stretch takes
// one grip. Each edit is ONE transaction (`ctx.commit(ops, label)`): an edit of a template's part
// asks once (`confirm` EXPLODE_TEMPLATE) and explodes it in the same transaction; a template
// moved whole moves by its centre and stays a template; an Erase that takes more than what was
// picked says what (`confirm` DELETE_DEPENDENTS) and sends `Delete{keep_parts: true}`. Ported
// from apeSection's prototype (`modify.ts`, `edits.ts`, `selectionLayer.ts`). No DOM, no
// module-scope state.
//
// ctx: {scene(), view, unit, sel, pts(), commit(ops, label), confirm, tell(text, level, code),
//       begin(tool), end(ended), tool(), cursor()}

import { lengthText } from "./input-parse.js";
import { newCrosstieHooks } from "./crosstie-hooks.js";
import {
  alsoWords, barAt, erasePlan, itemLabel, itemOf, kindWord, opIds, templatesBroken, tieBars,
} from "./selection.js";

export const MODIFY_TOOLS = Object.freeze([
  ["move", "Move"], ["copy", "Copy"], ["rotate", "Rotate"], ["mirror", "Mirror"], ["erase", "Erase"], ["array", "Array"],
].map((t) => Object.freeze(t)));
export const MODIFY_NAMES = Object.freeze({ ...Object.fromEntries(MODIFY_TOOLS), stretch: "Stretch" });
export const isModify = (tool) => Object.hasOwn(MODIFY_NAMES, tool);
const EXIT = Object.freeze({ key: "x", label: "Exit" });
const ARRAY_ITEMS = 3; // the default number of items, AutoCAD's <3>

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const translate = (d) => (p) => [p[0] + d[0], p[1] + d[1]];
const rotateAbout = (o, deg) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return (p) => [o[0] + (p[0] - o[0]) * c - (p[1] - o[1]) * s, o[1] + (p[0] - o[0]) * s + (p[1] - o[1]) * c];
};
const mirrorAbout = (a, b) => {
  const d = sub(b, a), n = Math.hypot(d[0], d[1]), u = n > 0 ? [d[0] / n, d[1] / n] : [1, 0];
  return (p) => {
    const v = sub(p, a), t = v[0] * u[0] + v[1] * u[1];
    return [2 * (a[0] + u[0] * t) - p[0], 2 * (a[1] + u[1] * t) - p[1]];
  };
};
const angleOf = (base, p) => (Math.atan2(p[1] - base[1], p[0] - base[0]) * 180) / Math.PI;
const round = (v) => Math.round(v * 1000) / 1000;

export function createModify(ctx) {
  let step = null, copies = 0, spacing = null, hot = null; // hot: {grip, dragging, moved, start}
  const tool = () => ctx.tool();
  const L = (mm) => `${ctx.unit === "mm" ? String(round(mm)) : lengthText(mm, ctx.unit)} ${ctx.unit}`;
  const pair = (d) => `(${L(d[0])}, ${L(d[1])})`;
  const what = (refs) => (refs.length === 1 ? itemLabel(ctx.scene(), refs[0], ctx.unit) : `${refs.length} objects`);
  const say = (text, level = "info", code = null) => ctx.tell(text, level, code);

  async function ask(code, title, message, danger, absent) {
    if (!ctx.confirm) return absent;
    return Boolean(await ctx.confirm({ code, title, message, danger }));
  }

  // One edit of `refs`: `make(ids)` the op on their entity ids. A move takes a template selected
  // whole by its centre (no break); copy and array leave the parts' templates whole; everything
  // else (and copy, rotate, mirror, array of a whole template) explodes it first, asked once.
  async function act(kind, make, label, refs = ctx.sel.refs(), extra = "") {
    const s = ctx.scene(), ops = [];
    let rest = refs;
    if (kind === "move") {
      rest = [];
      for (const r of refs) {
        const params = r.kind === "template" ? itemOf(s, r)?.params ?? null : null;
        const c = params?.center_mm;
        if (Array.isArray(c) && c.length >= 2) {
          const op = make([]);
          ops.push({ op: "EditSectionTemplate", template_id: r.id, template_params: { ...params, center_mm: [Number(c[0]) + op.dx_mm, Number(c[1]) + op.dy_mm] } });
        } else rest.push(r);
      }
    }
    const parts = kind !== "copy" && kind !== "array";
    if (rest.length) ops.push(make(opIds(s, rest)));
    const broken = [...new Set([...(parts ? templatesBroken(s, refs) : []), ...rest.filter((r) => r.kind === "template").map((r) => r.id)])];
    if (broken.length && !(await ask("EXPLODE_TEMPLATE", "Break the template?", `This breaks the template into separate objects.${extra} Continue?`, false, true))) {
      say("*Cancel*: the template is unchanged.", "info", "CANCELLED");
      return null;
    }
    const res = await ctx.commit([...broken.map((id) => ({ op: "ExplodeSectionTemplate", template_id: id })), ...ops], label);
    return res && res.ok ? res : null;
  }

  // Erase (Delete, E): the selection and only it, what else goes named first.
  async function erase() {
    const refs = ctx.sel.refs();
    if (!refs.length) { say("Erase: nothing is selected; click objects first", "error", "NOTHING_SELECTED"); return null; }
    const s = ctx.scene(), plan = erasePlan(s, refs), plural = refs.length > 1, label = what(refs);
    const also = plan.also.length ? `Deleting ${plural ? "these objects" : `this ${kindWord(refs[0].kind)}`} also removes ${alsoWords(plan.also, plural)}.` : "";
    const broken = templatesBroken(s, refs);
    if (also) {
      const message = `${also}${broken.length ? " This breaks the template into separate objects." : ""} Continue?`;
      if (!ctx.confirm) { say(`Erase: ${also} Nothing was deleted: the host takes no confirm.`, "error", "DELETE_DEPENDENTS"); return null; }
      if (!(await ask("DELETE_DEPENDENTS", "Delete more than selected?", message, true, false))) { say("*Cancel*: nothing was deleted.", "info", "CANCELLED"); return null; }
    } else if (broken.length && !(await ask("EXPLODE_TEMPLATE", "Break the template?", "This breaks the template into separate objects. Continue?", false, true))) {
      say("*Cancel*: the template is unchanged.", "info", "CANCELLED");
      return null;
    }
    const ops = [...broken.map((id) => ({ op: "ExplodeSectionTemplate", template_id: id })), { op: "Delete", entity_ids: plan.ids, keep_parts: true }];
    const res = await ctx.commit(ops, "Erase");
    if (!res?.ok) return null;
    const kept = plan.kept.length ? `; the ${plan.kept.length === 1 ? "bar it held stays" : `${plan.kept.length} bars they held stay`}` : "";
    say(`Deleted ${label}${plan.also.length ? `; also removed ${alsoWords(plan.also, plural)}` : ""}${kept}`, "info", "ERASED");
    return res;
  }

  // A hoop's or crosstie's grip dropped at `target` (null: corner `index` removed): the tie
  // re-routed through the bar there by `SetTieBars`. A corner must sit on a bar.
  async function retie(grip, target) {
    const owner = grip.owner, old = tieBars(ctx.scene(), owner), word = owner.kind === "hoop" ? "hoop" : "crosstie";
    const no = (text) => { say(text, "error", "RETIE_REFUSED"); return null; };
    let bars = [...old];
    if (target === null) {
      if (old.length <= 3) return no("A hoop needs at least 3 bars: this corner cannot be removed.");
      bars.splice(grip.index, 1);
    } else {
      const bar = barAt(ctx.scene(), target, 8 / Math.max(ctx.view.scale, 1e-9));
      if (bar === null) return no(`A ${word} ${owner.kind === "hoop" ? "corner" : "end"} must sit on a bar: nothing changed.`);
      if (grip.what === "hoop-mid") {
        if (old.includes(bar)) return no("The hoop already wraps that bar: nothing changed.");
        bars.splice(grip.index + 1, 0, bar);
      } else {
        if (bars[grip.index] === bar) return null;
        const other = bars.indexOf(bar);
        if (owner.kind === "crosstie" && other >= 0) return no("The crosstie's two ends would be on the same bar: nothing changed.");
        bars[grip.index] = bar;
        if (other >= 0) bars = bars.filter((b, i) => i === grip.index || b !== bar); // dropped on a bar it wraps: that corner goes
      }
    }
    if (owner.kind === "hoop" && bars.length < 3) return no("A hoop needs at least 3 bars: nothing changed.");
    const res = await act("stretch", () => ({ op: "SetTieBars", tie_id: owner.id, bar_ids: bars }), `Re-route ${word}`, [owner]);
    if (res) say(`${word === "hoop" ? "Hoop" : "Crosstie"} re-routed through ${tieBars(ctx.scene(), owner).length || bars.length} bars`, "info", "RETIED");
    return res;
  }

  // The hot grip placed at `target`: a bar or a face's corner moves; a tie's grip re-routes it.
  async function place(target) {
    const grip = hot?.grip;
    hot = null;
    ctx.end("finished");
    if (!grip) return null;
    if (grip.what === "hoop-corner" || grip.what === "hoop-mid" || grip.what === "tie-end") return retie(grip, target);
    const d = sub(target, grip.at);
    if (Math.hypot(d[0], d[1]) < 1e-9) return null;
    const res = await act("stretch", () => ({ op: "Translate", entity_ids: grip.moves.slice(), dx_mm: d[0], dy_mm: d[1] }), "Stretch", [grip.owner]);
    if (res) say(`Stretched ${grip.what === "bar" ? "the bar" : "the corner"} by ${pair(d)}`, "info", "STRETCHED");
    return res;
  }

  // --- the command's steps ------------------------------------------------------------------------

  function start(name) {
    copies = 0;
    spacing = null;
    if (name === "stretch") { step = "second"; return; }
    hot = null;
    step = ctx.sel.refs().length ? "base" : "select";
    if (name === "erase" && step === "base") void erase().finally(() => ctx.end("finished"));
  }

  const picking = () => isModify(tool()) && step === "select";

  function prompt() {
    const t = tool(), name = MODIFY_NAMES[t], u = ctx.unit, n = ctx.pts().length;
    if (step === "select") return { text: `${name}: Select objects (click, or drag a box), then press Enter`, expects: "pick", options: [] };
    if (t === "stretch") return { text: `Stretch: Stretch point for ${hot ? gripWords(hot.grip) : "the grip"}, or type @dx,dy (${u})`, expects: "point-or-distance", options: [] };
    if (t === "erase") return { text: "Erase: press Enter to erase the selection", expects: "none", options: [] };
    if (n === 0) {
      const first = t === "mirror" ? "First point of the mirror line" : "Base point";
      return { text: `${name}: ${first}, or type x,y (${u})`, expects: "point", options: [] };
    }
    if (t === "rotate") return { text: "Rotate: Angle in degrees, or click a point", expects: "point-or-angle", options: [] };
    if (t === "mirror") return { text: `Mirror: Second point of the mirror line, or type @dx,dy (${u})`, expects: "point-or-distance", options: [] };
    if (t === "array" && spacing) return { text: `Array: Number of items <${ARRAY_ITEMS}>`, expects: "count", options: [] };
    if (t === "array") return { text: `Array: Spacing point (the offset between items), or type @dx,dy (${u})`, expects: "point-or-distance", options: [] };
    if (t === "copy") return { text: `Copy: Second point, or type @dx,dy (${u}) or a distance toward the cursor [Exit]`, expects: "point-or-distance", options: [{ ...EXIT }] };
    return { text: `Move: Second point, or type @dx,dy (${u}) or a distance toward the cursor`, expects: "point-or-distance", options: [] };
  }

  const gripWords = (g) => ({ bar: "the bar", vertex: "the corner", "hoop-corner": "the hoop's corner (on a bar)", "hoop-mid": "a new hoop corner (on a bar)", "tie-end": "the crosstie's end (on a bar)" }[g.what]);

  // A point for the active modify command. True when it was this module's.
  async function point(pt) {
    const t = tool();
    if (!isModify(t)) return false;
    if (step === "select") return true; // clicks pick (the select session)
    if (t === "stretch") { await place(pt); return true; }
    const pts = ctx.pts();
    if (!pts.length) { pts.push(pt); step = "second"; return true; }
    const base = pts[0], d = sub(pt, base), refs = ctx.sel.refs(), label = what(refs);
    if (t === "move") {
      ctx.end("finished");
      if (await act("move", (ids) => ({ op: "Translate", entity_ids: ids, dx_mm: d[0], dy_mm: d[1] }), "Move", refs)) say(`Moved ${label} by ${pair(d)}`, "info", "MOVED");
    } else if (t === "copy") {
      if (await act("copy", (ids) => ({ op: "ArrayLinear", entity_ids: ids, dx_mm: d[0], dy_mm: d[1], copies: 1 }), "Copy", refs)) { copies += 1; say(`Copied ${label} by ${pair(d)}`, "info", "COPIED"); }
    } else if (t === "rotate") {
      await rotate(angleOf(base, pt));
    } else if (t === "mirror") {
      ctx.end("finished");
      if (Math.hypot(d[0], d[1]) < 1e-9) { say("Mirror: the two points of the mirror line are the same point", "error", "MIRROR_LINE"); return true; }
      if (await act("mirror", (ids) => ({ op: "Mirror", entity_ids: ids, ax_mm: base[0], ay_mm: base[1], bx_mm: pt[0], by_mm: pt[1] }), "Mirror", refs)) say(`Mirrored ${label}`, "info", "MIRRORED");
    } else if (t === "array") {
      if (Math.hypot(d[0], d[1]) < 1e-9) { say("Array: the spacing is zero; pick a point away from the base point", "error", "ARRAY_SPACING"); return true; }
      spacing = d;
    }
    return true;
  }

  async function rotate(angle) {
    const pts = ctx.pts(), base = pts[0], refs = ctx.sel.refs(), label = what(refs);
    ctx.end("finished");
    if (await act("rotate", (ids) => ({ op: "Rotate", entity_ids: ids, origin_x_mm: base[0], origin_y_mm: base[1], angle_deg: angle }), "Rotate", refs)) say(`Rotated ${label} by ${round(angle)}°`, "info", "ROTATED");
  }

  async function array(items) {
    const refs = ctx.sel.refs(), label = what(refs), d = spacing;
    ctx.end("finished");
    if (await act("array", (ids) => ({ op: "ArrayLinear", entity_ids: ids, dx_mm: d[0], dy_mm: d[1], copies: items - 1 }), "Array", refs)) say(`Arrayed ${label}: ${items} items, ${pair(d)} apart`, "info", "ARRAYED");
  }

  // A typed line this module reads (an angle, a count, an option); false: a point, read as usual.
  async function typed(raw) {
    const t = tool(), text = String(raw).trim();
    if (!isModify(t)) return false;
    if (step === "select") { say(`${MODIFY_NAMES[t]}: click objects (or drag a box), then press Enter`, "error", "PICK_OBJECTS"); return true; }
    if (t === "copy" && /^(x|exit)$/i.test(text)) { ctx.end("finished"); return true; }
    if (t === "rotate" && ctx.pts().length === 1) {
      const m = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:°|deg)?$/i.exec(text);
      if (m) { await rotate(Number(m[1])); return true; }
    }
    if (t === "array" && spacing) {
      const n = Number(text);
      if (Number.isInteger(n) && n >= 2 && n <= 1000) await array(n);
      else say(`Array: ${JSON.stringify(text)} is not a number of items from 2 to 1000`, "error", "ARRAY_ITEMS");
      return true;
    }
    return false;
  }

  // Enter, Space or right-click. True when this module handled it (the command goes on).
  async function finish() {
    const t = tool();
    if (!isModify(t)) return false;
    if (step === "select") {
      if (!ctx.sel.refs().length) { say(`${MODIFY_NAMES[t]}: nothing is selected`, "error", "NOTHING_SELECTED"); ctx.end("cancelled"); return true; }
      if (t === "erase") { ctx.end("finished"); await erase(); return true; }
      step = "base";
      return true;
    }
    if (t === "array" && spacing) { await array(ARRAY_ITEMS); return true; }
    ctx.end(t === "copy" && copies > 0 ? "finished" : "cancelled");
    return true;
  }

  // The rubber band at `cursor`: {base, to, f, ids} or null.
  function preview(cursor) {
    const t = tool();
    if (!isModify(t) || step === "select" || !cursor) return null;
    if (t === "stretch") {
      if (!hot) return null;
      const g = hot.grip, d = sub(cursor, g.at);
      if (g.what === "bar") return { base: g.at, to: cursor, f: translate(d), ids: new Set([g.owner.id]) };
      if (g.what === "vertex") return { base: g.at, to: cursor, f: (p) => (Math.hypot(p[0] - g.at[0], p[1] - g.at[1]) < 1e-9 ? [p[0] + d[0], p[1] + d[1]] : p), ids: new Set([g.owner.id]) };
      return { base: g.at, to: cursor, f: null, ids: new Set() };
    }
    const pts = ctx.pts();
    if (!pts.length || t === "erase") return null;
    const base = pts[0], ids = new Set(opIds(ctx.scene(), ctx.sel.refs()));
    if (t === "rotate") return { base, to: cursor, f: rotateAbout(base, angleOf(base, cursor)), ids };
    if (t === "mirror") return { base, to: cursor, f: Math.hypot(...sub(cursor, base)) > 1e-9 ? mirrorAbout(base, cursor) : null, ids };
    const d = t === "array" && spacing ? spacing : sub(cursor, base);
    return { base, to: t === "array" && spacing ? [base[0] + d[0], base[1] + d[1]] : cursor, f: translate(d), ids };
  }

  // --- grips ----------------------------------------------------------------------------------------

  // A press on a grip: Stretch starts from it. A drag places it where the button is let go; a
  // click without a drag keeps it for the next click or a typed point.
  function grip(g, sp) {
    ctx.begin("stretch"); // the tool switch resets the command's state first
    hot = { grip: g, dragging: true, moved: false, start: sp };
    ctx.pts().push(g.at.slice());
    step = "second";
  }
  function drag(sp) {
    if (!hot?.dragging) return false;
    if (Math.hypot(sp[0] - hot.start[0], sp[1] - hot.start[1]) > 4) hot.moved = true;
    return true;
  }
  async function release(target) {
    if (!hot?.dragging) return false;
    hot.dragging = false;
    if (hot.moved && target) await place(target);
    return true;
  }

  // The context menu's "Remove vertex" on a hoop's corner grip.
  const removeVertex = (g) => retie(g, null);

  // HP with three or more bars selected, CT with two: placed at once (noun-verb). Decided at
  // once: the commit's promise, or null when the command runs as usual.
  function nounVerb(name, params) {
    const refs = ctx.sel.refs();
    if (!refs.length || refs.some((r) => r.kind !== "bar")) return null;
    const ids = refs.map((r) => r.id), ring = String(params.hoop_designation || "Ø10"), spacing = Number(params.spacing_mm || 100);
    let op = null, done = "";
    if (name === "hoop" && ids.length >= 3) {
      op = { op: "AddHoop", bar_ids: ids, designation: ring, spacing_mm: spacing, hooks: String(params.hooks || "135") };
      done = `Hoop ${ring} placed on ${ids.length} bars`;
    } else if (name === "crosstie" && ids.length === 2) {
      op = { op: "AddCrosstie", bar_a_id: ids[0], bar_b_id: ids[1], designation: ring, spacing_mm: spacing, ...newCrosstieHooks(params) };
      done = `Crosstie ${ring} placed between 2 bars`;
    }
    if (!op) return null;
    return ctx.commit([op], name === "hoop" ? "Hoop" : "Crosstie").then((res) => { if (res?.ok) say(done, "info", "PLACED"); return res; });
  }

  return {
    start, picking, prompt, point, typed, finish, preview, grip, drag, release, erase, removeVertex, nounVerb,
    hot: () => hot?.grip ?? null, dragging: () => Boolean(hot?.dragging),
    reset() { step = null; copies = 0; spacing = null; hot = null; },
  };
}
