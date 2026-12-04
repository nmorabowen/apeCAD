// The prototype's selection oracle (apeSection `web/src/areas/drawing/selection.test.ts`,
// proto/app b7e4ea5), ported verbatim BEFORE the code moved (apeSection TARGET.md "Oracles";
// client API 5 features "selection" and "grips", ADR 0043 Errata 2, Proposed (prototype)): the
// hit test and its cycling order, window vs crossing, templates (every part picked on its own;
// the template whole only on purpose), the filters, what a Delete removes, and the grips that
// re-route a hoop or a crosstie through bars. Only the TypeScript types are stripped; vitest's
// `expect` is the small shim below; the prototype's `Viewport` is the client's own
// (`canvas2d.js::createViewport`). Its shared-value, common-field and count cases are the
// Properties panel's vocabulary and stay in apeSection; its view-mirror case went with the mirror.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createViewport } from "../../src/apeCAD/scratchpad/static/section/canvas2d.js";
import {
  boxMode, boxOf, boxSelect, commonTemplate, erasePlan, gripAt, gripsOf, gripTarget, hitCandidates,
  hitTest, normalise, opIds, selectAll, selectKind, selectSimilar, shapeInBox, shapesOf, templateRefOf,
  templatesBroken, toggle, wholeSectionRefs,
} from "../../src/apeCAD/scratchpad/static/section/selection.js";

function expect(actual) {
  const m = {
    toBe: (v) => assert.equal(actual, v),
    toEqual: (v) => assert.deepEqual(actual, v),
    toBeNull: () => assert.equal(actual, null),
    toContainEqual: (v) => assert.ok(actual.some((x) => { try { assert.deepEqual(x, v); return true; } catch { return false; } }), `${JSON.stringify(actual)} contains ${JSON.stringify(v)}`),
  };
  m.not = { toContainEqual: (v) => assert.ok(!actual.some((x) => { try { assert.deepEqual(x, v); return true; } catch { return false; } }), `${JSON.stringify(actual)} lacks ${JSON.stringify(v)}`) };
  return m;
}

/** A 500 x 500 column (template 1: face 6, bars 8 and 10, hoop 23), a free bar 50 and a free
 * crosstie 60, as the client normalises a scene. */
function scene() {
  return {
    points: [
      { entity_id: 2, x_mm: -250, y_mm: -250 },
      { entity_id: 3, x_mm: 250, y_mm: -250 },
      { entity_id: 4, x_mm: 250, y_mm: 250 },
      { entity_id: 5, x_mm: -250, y_mm: 250 },
      { entity_id: 7, x_mm: -190, y_mm: -190 },
      { entity_id: 9, x_mm: 190, y_mm: -190 },
      { entity_id: 49, x_mm: 400, y_mm: 0 },
    ],
    section_faces: [
      { id: 6, entity_id: 6, role: "concrete", material: "C28", boundary: { kind: "ring", ring_mm: [[-250, -250], [250, -250], [250, 250], [-250, 250]] }, holes: [] },
    ],
    concrete_faces: [],
    bars: [
      { id: 8, entity_id: 8, point_id: 7, centre_mm: [-190, -190], designation: "Ø20", diameter_mm: 20 },
      { id: 10, entity_id: 10, point_id: 9, centre_mm: [190, -190], designation: "Ø20", diameter_mm: 20 },
      { id: 50, entity_id: 50, point_id: 49, centre_mm: [400, 0], designation: "Ø16", diameter_mm: 16 },
    ],
    hoops: [{ id: 23, entity_id: 23, display_ring_mm: [[-200, -200], [200, -200], [200, 200], [-200, 200]], designation: "Ø12", spacing_mm: 70, hooks: "135" }],
    crossties: [{ id: 60, entity_id: 60, start_mm: [-190, 0], end_mm: [190, 0], designation: "Ø10", spacing_mm: 100, hooks: "135-135" }],
    wall_legs: [],
    circular_ties: [],
    cover_guides: [],
    templates: [{ id: 1, entity_id: 1, template: "rect_column", params: { center_mm: [0, 0] }, child_ids: [2, 3, 4, 5, 6, 7, 8, 9, 10, 23] }],
  };
}

/** 1 px = 1 mm, origin at (500, 500) of a 1000 x 1000 canvas (y up). */
function view() {
  const v = createViewport({ width: 1000, height: 1000 });
  v.scale = 1;
  v.panX = 500;
  v.panY = 500;
  return v;
}

describe("hitTest", () => {
  const s = scene();
  const shapes = shapesOf(s);
  const v = view();
  const at = (x, y) => v.worldToScreen([x, y]);
  it("picks the nearest bar first, then lines, then the face under the cursor", () => {
    expect(hitTest(shapes, at(-188, -191), v)?.ref).toEqual({ id: 8, kind: "bar" });
    expect(hitTest(shapes, at(0, 2), v)?.ref).toEqual({ id: 60, kind: "crosstie" });
    expect(hitTest(shapes, at(0, 199), v)?.ref).toEqual({ id: 23, kind: "hoop" });
    expect(hitTest(shapes, at(0, 100), v)?.ref).toEqual({ id: 6, kind: "face" });
    expect(hitTest(shapes, at(700, 700), v)).toBeNull();
  });
  it("picks every part of a template on its own; the template only on purpose", () => {
    expect(hitTest(shapes, at(0, 199), v)?.ref.kind).toBe("hoop");
    expect(hitTest(shapes, at(0, 100), v)?.ref.kind).toBe("face");
    expect(templateRefOf(s, { id: 23, kind: "hoop" })).toEqual({ id: 1, kind: "template" });
    expect(templateRefOf(s, { id: 6, kind: "face" })).toEqual({ id: 1, kind: "template" });
    expect(templateRefOf(s, { id: 60, kind: "crosstie" })).toBeNull();
  });
  it("where marks overlap: on it, the one on top (bar > crosstie > hoop > face); else the nearest", () => {
    // A crosstie whose end is at bar 10's centre.
    const t = { ...s, crossties: [{ id: 61, entity_id: 61, start_mm: [190, -190], end_mm: [190, 150], designation: "Ø10", spacing_mm: 100 }] };
    const sh = shapesOf(t);
    // At the bar's centre: the bar, then the crosstie (Shift+Space reaches it), then the face.
    expect(hitCandidates(sh, at(190, -190), v).map((c) => c.ref.kind)).toEqual(["bar", "crosstie", "hoop", "face"]);
    // On the tie just past the bar's disc: the tie wins, the bar is next.
    expect(hitCandidates(sh, at(190, -176), v).map((c) => c.ref.kind).slice(0, 2)).toEqual(["crosstie", "bar"]);
  });
});

describe("window vs crossing", () => {
  const s = scene();
  const shapes = shapesOf(s);
  it("is a window dragged left to right, a crossing right to left", () => {
    expect(boxMode(10, 200)).toBe("window");
    expect(boxMode(200, 10)).toBe("crossing");
  });
  it("a window takes what is wholly inside; a crossing also what it touches", () => {
    // A box around bar 8 and half of the crosstie.
    const box = boxOf([-220, -220], [0, 10]);
    expect(boxSelect(s, shapes, box, "window")).toEqual([{ id: 8, kind: "bar" }]);
    const crossing = boxSelect(s, shapes, box, "crossing");
    expect(crossing).toContainEqual({ id: 8, kind: "bar" });
    expect(crossing).toContainEqual({ id: 60, kind: "crosstie" });
    // The hoop's line passes through the box too: the hoop is taken on its own, never the template.
    expect(crossing).toContainEqual({ id: 23, kind: "hoop" });
    expect(crossing).not.toContainEqual({ id: 1, kind: "template" });
    expect(boxSelect(s, shapes, boxOf([-10, 195], [10, 205]), "crossing")).toEqual([{ id: 23, kind: "hoop" }]);
  });
  it("a crossing box wholly inside a face does not take the face", () => {
    const face = shapes.find((sh) => sh.ref.id === 6);
    expect(shapeInBox(face, boxOf([-10, 50], [10, 60]), "crossing")).toBe(false);
    expect(shapeInBox(face, boxOf([240, 0], [260, 10]), "crossing")).toBe(true);
    expect(shapeInBox(face, boxOf([240, 0], [260, 10]), "window")).toBe(false);
  });
  it("a window around everything takes each part, not the template as a unit", () => {
    const all = boxSelect(s, shapes, boxOf([-300, -300], [500, 300]), "window");
    expect(all).toEqual([
      { id: 6, kind: "face" },
      { id: 23, kind: "hoop" },
      { id: 60, kind: "crosstie" },
      { id: 8, kind: "bar" },
      { id: 10, kind: "bar" },
      { id: 50, kind: "bar" },
    ]);
    expect(commonTemplate(s, all)).toBeNull();
    expect(commonTemplate(s, all.filter((r) => r.id !== 60 && r.id !== 50))?.["template"]).toBe("rect_column");
    // A window around two bars of the column (not all of it) takes those bars.
    expect(boxSelect(s, shapes, boxOf([-220, -220], [220, -150]), "window")).toEqual([
      { id: 8, kind: "bar" },
      { id: 10, kind: "bar" },
    ]);
  });
  it("a disc touched at its edge is taken by a crossing", () => {
    const bar = shapes.find((sh) => sh.ref.id === 50);
    expect(shapeInBox(bar, boxOf([405, -2], [420, 2]), "crossing")).toBe(true);
    expect(shapeInBox(bar, boxOf([409, -2], [420, 2]), "crossing")).toBe(false);
  });
});

describe("the selection set and the filters", () => {
  const s = scene();
  it("Shift+click toggles; normalise drops duplicates and the parts of a selected template", () => {
    const a = toggle([], { id: 8, kind: "bar" });
    expect(toggle(a, { id: 8, kind: "bar" })).toEqual([]);
    expect(normalise(s, [{ id: 8, kind: "bar" }, { id: 1, kind: "template" }, { id: 8, kind: "bar" }, { id: 50, kind: "bar" }])).toEqual([
      { id: 1, kind: "template" },
      { id: 50, kind: "bar" },
    ]);
  });
  it("select all, by kind, and similar (bars of the same size)", () => {
    expect(selectAll(s).map((r) => r.id)).toEqual([6, 23, 60, 8, 10, 50]);
    // The whole section: a template as one unit, the free objects one by one.
    expect(wholeSectionRefs(s)).toEqual([
      { id: 1, kind: "template" },
      { id: 60, kind: "crosstie" },
      { id: 50, kind: "bar" },
    ]);
    expect(selectKind(s, "bar").map((r) => r.id)).toEqual([8, 10, 50]);
    expect(selectSimilar(s, [{ id: 8, kind: "bar" }]).map((r) => r.id)).toEqual([8, 10]);
    expect(selectSimilar(s, [{ id: 50, kind: "bar" }]).map((r) => r.id)).toEqual([50]);
  });
  it("names the templates an edit breaks, and a template's parts for an op", () => {
    expect(templatesBroken(s, [{ id: 8, kind: "bar" }, { id: 50, kind: "bar" }])).toEqual([1]);
    expect(templatesBroken(s, [{ id: 1, kind: "template" }])).toEqual([]);
    expect(opIds(s, [{ id: 1, kind: "template" }, { id: 50, kind: "bar" }]).sort((a, b) => a - b)).toEqual([6, 8, 10, 23, 50]);
  });
});

describe("grips", () => {
  const s = scene();
  const v = view();
  it("a bar's centre and a face's corners (matched to their points)", () => {
    const g = gripsOf(s, [{ id: 50, kind: "bar" }, { id: 6, kind: "face" }]);
    expect(g.map((x) => [x.what, x.moves])).toEqual([
      ["bar", [50]],
      ["vertex", [2]],
      ["vertex", [3]],
      ["vertex", [4]],
      ["vertex", [5]],
    ]);
    expect(gripAt(g, v.worldToScreen([248, 251]), v)?.moves).toEqual([4]);
    expect(gripAt(g, v.worldToScreen([200, 200]), v)).toBeNull();
  });
  it("snaps the target to the grid, then ortho from the grip", () => {
    expect(gripTarget([0, 0], [123, 37], { snap: true, step: 50, ortho: false })).toEqual([100, 50]);
    expect(gripTarget([0, 0], [123, 37], { snap: false, step: 50, ortho: true })).toEqual([123, 0]);
    expect(gripTarget([0, 0], [20, 90], { snap: false, step: 50, ortho: true })).toEqual([0, 90]);
  });
});

/** rect_column as apeCAD draws it: hoop 23 through the corner bars 8, 12, 16, 20; crossties 24
 * (bars 10-18) and 25 (bars 14-22); face 6 with cover guide 26. */
function column() {
  const bar = (id, x, y) => ({ id, entity_id: id, point_id: id - 1, centre_mm: [x, y], designation: "Ø20", diameter_mm: 20, material: "A42", label: null });
  return {
    bars: [bar(8, -188, -188), bar(10, 0, -188), bar(12, 188, -188), bar(14, 188, 0), bar(16, 188, 188), bar(18, 0, 188), bar(20, -188, 188), bar(22, -188, 0)],
    hoops: [{ id: 23, entity_id: 23, bar_ids: [8, 12, 16, 20], designation: "Ø12", spacing_mm: 70, hooks: "135" }],
    crossties: [
      { id: 24, entity_id: 24, bar_a_id: 10, bar_b_id: 18, designation: "Ø12", spacing_mm: 70, hooks: "135-135" },
      { id: 25, entity_id: 25, bar_a_id: 14, bar_b_id: 22, designation: "Ø12", spacing_mm: 70, hooks: "135-135" },
    ],
    section_faces: [{ id: 6, entity_id: 6, role: "concrete", boundary: { kind: "ring", ring_mm: [[-250, -250], [250, -250], [250, 250], [-250, 250]] } }],
    cover_guides: [{ id: 26, entity_id: 26, face_id: 6, cover_mm: 40 }],
    wall_legs: [],
    templates: [],
  };
}

describe("what a Delete removes (apeCAD's cascade, measured on rect_column)", () => {
  const s = column();
  it("a crosstie alone: the two bars it held stay (keep_parts), no op puts them back", () => {
    const p = erasePlan(s, [{ id: 24, kind: "crosstie" }]);
    expect(p.ids).toEqual([24]);
    expect(p.also).toEqual([]);
    expect(p.kept.map((r) => r.id)).toEqual([10, 18]);
    expect(Object.keys(p).sort()).toEqual(["also", "ids", "kept"]);
  });
  it("a hoop alone: its four corner bars stay", () => {
    const p = erasePlan(s, [{ id: 23, kind: "hoop" }]);
    expect(p.also).toEqual([]);
    expect(p.kept.map((r) => r.id)).toEqual([8, 12, 16, 20]);
  });
  it("a bar: the hoop or crosstie through it goes too (named for the confirm)", () => {
    expect(erasePlan(s, [{ id: 8, kind: "bar" }]).also).toEqual([{ id: 23, kind: "hoop" }]);
    const p = erasePlan(s, [{ id: 10, kind: "bar" }]);
    expect(p.also).toEqual([{ id: 24, kind: "crosstie" }]);
    // A crosstie that goes because it lost a bar takes nothing with it: its other bar stays as is.
    expect(p.kept).toEqual([]);
  });
  it("a face: its cover guide goes too; a bar and its hoop together: nothing more", () => {
    expect(erasePlan(s, [{ id: 6, kind: "face" }]).also).toEqual([{ id: 26, kind: "cover" }]);
    const p = erasePlan(s, [{ id: 23, kind: "hoop" }, { id: 8, kind: "bar" }]);
    expect(p.also).toEqual([]);
    expect(p.kept.map((r) => r.id)).toEqual([12, 16, 20]);
  });
});

describe("hoops and crossties are loops through bars", () => {
  const s = column();
  it("a selected hoop has a grip at each corner bar and a midpoint grip on each leg; a crosstie one at each end", () => {
    const g = gripsOf(s, [{ id: 23, kind: "hoop" }]);
    expect(g.filter((x) => x.what === "hoop-corner").map((x) => x.at)).toEqual([[-188, -188], [188, -188], [188, 188], [-188, 188]]);
    expect(g.filter((x) => x.what === "hoop-mid")[0].at).toEqual([0, -188]);
    expect(gripsOf(s, [{ id: 24, kind: "crosstie" }]).map((x) => x.at)).toEqual([[0, -188], [0, 188]]);
  });
});
