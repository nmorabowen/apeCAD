// Client API 5 features "selection", "grips" and "modify" (ADR 0043 Errata 2, Proposed
// (prototype)), wired into the editor: `create(container, {selection: true, ...})` turns them on;
// without the option the client is API 4's, byte for byte. The selection is the client's own
// (`select-session.js`), so a host shows it, never computes it: the `selection` event says what a
// person picked ({ids, items, whole, cause}); `setSelection` and `selectBy` set it for the host
// and never echo. The modify commands and a grip's Stretch are `modify.js`'s; the paint is
// `select-paint.js`'s. Every hook here is one call from `apecad-section.js`. No DOM access.
//
// ctx: {scene(), view, unit, params, selectedIds, emit(type, payload), tell(text, level, code), overlayActive(),
//       confirm, commit(ops, label), begin(tool), end(ended), tool(), pts(), idle(), snap()}
// Feature "annotations" (ADR 0043 Errata 3) rides on it: the Construction layer's commands
// (`annotate-session.js`) are owned here as the modify commands are.

import { ANNOTATE_TOOLS, createAnnotate, isAnnotate } from "./annotate-session.js";
import { createModify, isModify, MODIFY_NAMES, MODIFY_TOOLS } from "./modify.js";
import { paintSelection } from "./select-paint.js";
import { createSelectSession } from "./select-session.js";
import { queryAnswer, queryFields } from "./select-query.js";
import { createTint } from "./tint-feature.js";
import { paintTint } from "./tint-paint.js";

export { ANNOTATE_TOOLS, isAnnotate, isModify, MODIFY_NAMES, MODIFY_TOOLS };

// `create`'s `selection` option: absent or false is API 4; true turns the three features on.
export function selectionOption(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return true;
  throw new Error(`APECADSection.create: selection must be true or false, not ${JSON.stringify(value)}`);
}

export function createSelectFeature(ctx) {
  let modify = null;
  const sel = createSelectSession({
    scene: ctx.scene, view: ctx.view, get unit() { return ctx.unit; }, selectedIds: ctx.selectedIds,
    emit: (p) => ctx.emit("selection", p),
    idle: ctx.idle, picking: () => modify.picking(),
    grip: (g, sp) => modify.grip(g, sp),
  });
  modify = createModify({
    scene: ctx.scene, view: ctx.view, get unit() { return ctx.unit; }, sel, pts: ctx.pts, commit: ctx.commit, confirm: ctx.confirm,
    tell: ctx.tell, begin: ctx.begin, end: ctx.end, tool: ctx.tool,
  });
  const ann = createAnnotate({ scene: ctx.scene, view: ctx.view, get unit() { return ctx.unit; }, pts: ctx.pts, commit: ctx.commit, tell: ctx.tell, end: ctx.end, tool: ctx.tool, snap: ctx.snap });
  const mine = () => isAnnotate(ctx.tool());
  // Feature "tint" (Errata 8): colour by material name; a shown results overlay suspends it.
  const tint = createTint({ scene: ctx.scene, suspended: () => ctx.overlayActive?.() === true });

  return {
    sel, modify,
    owns: (tool) => isModify(tool) || isAnnotate(tool),
    // The tool changed: a modify command starts (an Erase with a selection erases at once).
    switched(tool) { modify.reset(); ann.reset(); if (isModify(tool)) modify.start(tool); if (isAnnotate(tool)) ann.start(tool); },
    prompt: () => (mine() ? ann.prompt() : modify.prompt()),
    annPreview: (cursor) => ann.preview(cursor),
    // A bar being moved snaps to a bar's hoop seats as a bar being placed does.
    barR() {
      const g = modify.hot();
      if (g?.what === "bar") return (Number(ctx.scene().bars?.find((b) => Number(b.entity_id ?? b.id) === g.owner.id)?.diameter_mm) || 16) / 2;
      return null;
    },
    // A dimension line's location is a free point: no perpendicular, polar or ortho from the origins.
    freePoint: () => mine() && ann.placing(),
    point: (pt) => (mine() ? ann.point(pt) : modify.point(pt)),
    typed: (raw) => (mine() ? ann.typed(raw) : modify.typed(raw)),
    finish: () => (mine() ? ann.finish() : modify.finish()),
    // The mouse. Each is true when this feature took the event.
    down: (sp, evt) => sel.down(sp, evt),
    move(sp) { return modify.drag(sp) || sel.move(sp); },
    up: (sp, target) => (modify.dragging() ? (void modify.release(target), true) : sel.up(sp)),
    pressing: () => sel.press() !== null || modify.dragging(),
    // A right-click with nothing in progress: the hoop corner grip there, or the object under it
    // selected first; the `contextmenu` payload's `grip`.
    context(sp) {
      const g = sel.contextAt(sp);
      return g ? { what: g.what, owner_id: g.owner.id, index: g.index, at: g.at.slice() } : null;
    },
    removeVertex(grip) {
      const g = sel.grips().find((x) => x.what === "hoop-corner" && x.owner.id === grip?.owner_id && x.index === grip?.index);
      if (!g) return Promise.resolve({ ok: false, status: 422, error: { code: "INVALID_ARGUMENT", message: "removeVertex takes a hoop corner grip of the selection, as the contextmenu event gave it" } });
      return modify.removeVertex(g).then((res) => res ?? { ok: false });
    },
    sceneChanged: (before) => sel.sceneChanged(before),
    pick: () => sel.pick(),
    cycle: () => sel.cycle(),
    clear: () => sel.clear(),
    selectAll: () => sel.all(), // Ctrl+A: a person's, so it emits; the pick filter applies
    erase: () => modify.erase(),
    nounVerb: (name) => modify.nounVerb(name, ctx.params),
    hot: () => modify.hot(),
    paint(c2d, { palette, sp, cursor }) {
      if (tint.active()) paintTint(c2d, ctx.view, tint.match(), tint.groups(), palette);
      paintSelection(c2d, ctx.view, { scene: ctx.scene(), sel, hot: modify.hot(), preview: modify.preview(cursor), pick: sel.pick(), sp, palette });
    },
    // The API 5 methods a host calls; `redraw` after a change, `toCanvas(clientX, clientY)`.
    // Features "pickfilter" and "query" (Errata 7): the filter is view state; a query reads.
    // Feature "tint" (Errata 8): view state too, `tint-feature.js`.
    hostApi(redraw, toCanvas) {
      const after = (out) => { redraw(); return out; };
      return {
        getSelection: () => sel.payload("host"),
        setSelection: (arg) => after(sel.setFromHost(arg)),
        selectBy: (by) => after(sel.selectBy(by)),
        getPickFilter: () => sel.getFilter(),
        setPickFilter: (classes) => after(sel.setFilter(classes)),
        query: (where) => queryAnswer(ctx.scene(), where),
        queryFields: (kind) => queryFields(ctx.scene(), kind),
        setTint: (spec) => after(tint.set(spec)),
        getTint: () => tint.get(),
        pickAt(clientX, clientY, opts = {}) {
          if (clientX === null || clientX === undefined) return after(sel.pickAt(null));
          if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) throw new Error("APECADSection.pickAt: expected clientX and clientY numbers, or null to clear");
          const out = sel.pickAt(toCanvas(clientX, clientY), opts ?? {});
          return opts?.show === true ? after(out) : out;
        },
      };
    },
  };
}
