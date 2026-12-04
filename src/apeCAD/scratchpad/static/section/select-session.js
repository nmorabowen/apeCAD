// The section client's selection, live (client API 5 feature "selection"; ADR 0043 Errata 2,
// Proposed (prototype)): what is selected, what the cursor rests on (and which of several
// candidates a click takes: Shift+Space cycles them), and what a press, a drag and a release
// with Select armed do. AutoCAD's rules, from `selection.js`: a click takes the one object under
// the cursor on its own (Shift+click adds or removes it); a drag left to right is a window
// (wholly inside), right to left a crossing (touching); a double-click on a template's part takes
// the whole template, on the concrete the whole section. A press on a grip of the selection
// hands the grip to `ctx.grip` (a stretch). No DOM, no module-scope state.
//
// ctx: {scene(), view, unit, selectedIds, emit(payload), idle(), picking(), grip(grip, sp)}

import {
  boxMode, boxOf, boxSelect, gripAt, gripsOf, hitCandidates, itemLabel, itemOf, normalise, refOf,
  sameRef, SELECT_KINDS, selectAll, selectKind, selectSimilar, shapesOf, templateOwning, templateParts,
  templateRefOf, toggle, wholeSectionRefs,
} from "./selection.js";

export const DRAG_PX = 4; // a press that moves further is a box (or a grip's drag)

const keyOf = (refs) => refs.map((r) => `${r.kind}:${r.id}`).join(",");
const idOf = (item) => Number(item?.entity_id ?? item?.id);

export function createSelectSession(ctx) {
  let refs = [], whole = false, hover = null, press = null;

  const scene = () => ctx.scene();

  // The renderer's highlight: a template stands for its drawn children.
  function syncIds() {
    ctx.selectedIds.clear();
    for (const r of refs) {
      ctx.selectedIds.add(r.id);
      if (r.kind === "template") for (const p of templateParts(scene(), r.id)) ctx.selectedIds.add(p.id);
    }
  }

  // The `selection` event and `getSelection()`: ids, one item per selected object, whole, cause.
  function payload(cause) {
    const s = scene();
    const items = refs.map((r) => {
      const owner = r.kind === "template" ? null : templateOwning(s, r.id);
      return { id: r.id, kind: r.kind, label: itemLabel(s, r, ctx.unit), template_id: owner ? idOf(owner) : null };
    });
    return { ids: refs.map((r) => r.id), items, whole, cause };
  }

  // Set the selection; `emit` false for a host's own call (it never echoes back).
  function set(next, cause = "user", emit = true, asWhole = false) {
    const out = normalise(scene(), next);
    const changed = keyOf(out) !== keyOf(refs) || whole !== asWhole;
    refs = out;
    whole = asWhole && out.length > 0;
    syncIds();
    if (changed && emit) ctx.emit(payload(cause));
    return payload(cause);
  }

  // A host's `setSelection(ids | {whole: true})`: by entity id (a template's id takes it whole).
  function setFromHost(arg) {
    if (arg && typeof arg === "object" && !Array.isArray(arg)) {
      if (arg.whole !== true) throw new Error("APECADSection.setSelection: expected a list of entity ids or {whole: true}");
      return set(wholeSectionRefs(scene()), "host", false, true);
    }
    if (!Array.isArray(arg) || arg.some((id) => !Number.isInteger(id))) throw new Error("APECADSection.setSelection: expected a list of entity ids (whole numbers) or {whole: true}");
    const found = [], missing = [];
    for (const id of arg) {
      const ref = refOf(scene(), id);
      if (ref) found.push(ref);
      else missing.push(id);
    }
    const out = set(found, "host", false);
    return missing.length ? { ...out, missing } : out;
  }

  // `selectBy({all: true} | {kind} | {similar: true})`: the filters; the payload, no event.
  function selectBy(by) {
    const s = scene();
    if (by?.all === true) return set(selectAll(s), "host", false);
    if (by?.similar === true) return set(selectSimilar(s, refs), "host", false);
    if (typeof by?.kind === "string" && SELECT_KINDS.includes(by.kind)) return set(selectKind(s, by.kind), "host", false);
    throw new Error(`APECADSection.selectBy: expected {all: true}, {similar: true} or {kind} with kind one of ${SELECT_KINDS.join(", ")}`);
  }

  // After the scene changed: the selection keeps what is still there; a template that went
  // (exploded) leaves its parts selected; the whole section stays whole. Emits cause "edit".
  function sceneChanged(before) {
    hover = null;
    const s = scene();
    if (whole) { set(wholeSectionRefs(s), "edit", true, true); return; }
    const next = [];
    for (const r of refs) {
      if (itemOf(s, r) !== null) next.push(r);
      else if (r.kind === "template" && before) next.push(...templateParts(before, r.id).filter((p) => itemOf(s, p) !== null));
    }
    set(next, "edit");
  }

  // What the cursor rests on; the cycling index survives while the candidates stay the same.
  function hoverAt(sp) {
    const shapes = ctx.idle() || ctx.picking() ? hitCandidates(shapesOf(scene()), sp, ctx.view) : [];
    const key = keyOf(shapes.map((s) => s.ref));
    if (hover && hover.key === key) { hover.at = sp; return hover; }
    hover = shapes.length ? { at: sp, shapes, index: 0, key } : null;
    return hover;
  }

  // What a click at `sp` takes: the cycled candidate where the cursor rests, else the first.
  function taken(sp) {
    const all = hitCandidates(shapesOf(scene()), sp, ctx.view);
    if (hover && hover.shapes.length > 1 && Math.hypot(hover.at[0] - sp[0], hover.at[1] - sp[1]) <= 3 && keyOf(all.map((s) => s.ref)) === hover.key) return all[hover.index] ?? null;
    return all[0] ?? null;
  }

  const grips = () => gripsOf(scene(), refs);

  // A left press with Select armed (or a modify command picking): true when it was taken.
  function down(sp, evt) {
    if (!ctx.idle() && !ctx.picking()) return false;
    const grip = evt.shiftKey || (evt.detail ?? 1) >= 2 || !ctx.idle() ? null : gripAt(grips(), sp, ctx.view); // a double-click is never a grip
    if (grip) { press = null; ctx.grip(grip, sp); return true; }
    press = { start: sp, at: sp, shift: Boolean(evt.shiftKey), box: false, detail: evt.detail ?? 1 };
    return true;
  }

  function move(sp) {
    if (!press) { hoverAt(sp); return false; }
    press.at = sp;
    if (!press.box && Math.hypot(sp[0] - press.start[0], sp[1] - press.start[1]) > DRAG_PX) press.box = true;
    return true;
  }

  // The release: a box takes what it holds; a click the object under it (or clears).
  function up(sp) {
    const p = press;
    if (!p) return false;
    press = null;
    p.at = sp;
    const s = scene();
    if (p.box || Math.hypot(sp[0] - p.start[0], sp[1] - p.start[1]) > DRAG_PX) {
      const box = boxOf(ctx.view.screenToWorld(p.start), ctx.view.screenToWorld(sp));
      const took = boxSelect(s, shapesOf(s), box, boxMode(p.start[0], sp[0]));
      set(p.shift ? [...refs, ...took] : took);
      return true;
    }
    const hit = taken(p.start);
    if (!hit) { if (!p.shift) set([]); return true; }
    if (p.detail >= 2 && !p.shift && ctx.idle()) {
      if (hit.ref.kind === "face" && hit.layer === "concrete") { set(wholeSectionRefs(s), "user", true, true); return true; }
      const t = templateRefOf(s, hit.ref);
      if (t) { set([t]); return true; }
    }
    set(p.shift ? toggle(refs, hit.ref) : [hit.ref]);
    return true;
  }

  // Shift+Space: the next candidate under the cursor is the one a click takes.
  function cycle() {
    if (!hover || hover.shapes.length < 2 || press) return false;
    hover.index = (hover.index + 1) % hover.shapes.length;
    return true;
  }

  // The `cursor` event's `pick`: several objects under the cursor, and which a click takes.
  function pick() {
    if (!hover || hover.shapes.length < 2 || press || !(ctx.idle() || ctx.picking())) return null;
    const ref = hover.shapes[hover.index].ref, label = itemLabel(scene(), ref, ctx.unit);
    return { index: hover.index, count: hover.shapes.length, id: ref.id, kind: ref.kind, label, text: `${hover.index + 1} of ${hover.shapes.length} · ${label} · Shift+Space: next` };
  }

  // A right-click: the corner grip of a selected hoop there, else the object under it is
  // selected first (as a click would) and null.
  function contextAt(sp) {
    const grip = gripAt(grips(), sp, ctx.view);
    if (grip && grip.what === "hoop-corner") return grip;
    const hit = taken(sp);
    if (hit && !refs.some((r) => sameRef(r, hit.ref))) set([hit.ref]);
    return null;
  }

  return {
    refs: () => refs, whole: () => whole, payload, set, setFromHost, selectBy, sceneChanged,
    down, move, up, cycle, pick, contextAt, grips,
    hover: () => (hover && !press ? hover : null), press: () => press,
    clear: () => set([]),
  };
}
