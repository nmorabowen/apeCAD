// Client API 5 feature "annotations" (ADR 0044, ADR 0043 Errata 3, Proposed (prototype)): the
// Construction layer's pure geometry, its commands through a recording transport (each line or
// dimension ONE transaction, a snapped end anchored), the layer's show/hide as view state, and
// annotations picked through the same selection. The oracles are the requests the transport
// receives and the events heard.
import assert from "node:assert/strict";
import test from "node:test";

import { API_FEATURES, create, EVENTS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import {
  annotationShapes, circleDimensionOp, dimGeometry, dimText, dimensionOp, distWords, foldDeg, lineToOffset, linearAxis,
  measure, offsetOp, ringArea, withoutAnnotations, xlineOp,
} from "../../src/apeCAD/scratchpad/static/section/annotate.js";
import { createLayers } from "../../src/apeCAD/scratchpad/static/section/annotate-layer.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const RING = [[-200, -300], [200, -300], [200, 300], [-200, 300]];
const bar = (id, x, y) => ({ entity_id: id, centre_mm: [x, y], diameter_mm: 20, designation: "Ø20" });
const XL = { entity_id: 30, through_mm: [0, 100], angle_deg: 0, label: null };
const DIM = { entity_id: 31, kind: "linear", axis: "x", a_mm: [-150, -250], b_mm: [150, -250], at_mm: [0, -350], value_mm: 300, anchor_a_id: 2, anchor_b_id: null, label: null };

function host(extra = {}) {
  const requests = [];
  const scene = {
    section_faces: [{ entity_id: 1, role: "concrete", material: "C28", boundary: { kind: "ring", ring_mm: RING }, holes: [] }],
    bars: [bar(2, -150, -250), bar(3, 150, -250)],
    ...extra,
  };
  const send = async (req) => {
    if (req.action === "apply") requests.push(req);
    if (req.action === "draft") return { ok: true, status: 200, revision: 1, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, revision: 1 + requests.length, scene: JSON.parse(JSON.stringify(scene)), created_ids: [] };
  };
  send.transportVersion = 2;
  send.requests = requests;
  return send;
}

async function mount(opts = {}, extra = {}) {
  const container = { children: [], tabIndex: -1, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, removeEventListener() {} };
  const transport = host(extra);
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true, confirm: async () => true, drafting: { osnap: { on: true, modes: ["endpoint", "intersection", "barcentre"] } }, ...opts });
  const canvas = container.children[0].children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  ed.setView({ scale: 1, panX: 400, panY: 300 });
  const sp = ([x, y]) => ({ clientX: x + 400, clientY: 600 - (y + 300) });
  const fire = (type, w) => canvas.dispatchEvent({ type, button: 0, detail: 1, ...sp(w) });
  const click = async (w) => { fire("mousemove", w); fire("mousedown", w); fire("mouseup", w); await tick(5); };
  const of = (type) => heard.filter(([t]) => t === type).map(([, p]) => p);
  return {
    ed, transport, of, click,
    ops: () => transport.requests.map((r) => r.ops ?? [r.op]),
    labels: () => transport.requests.map((r) => r.label),
    prompt: () => of("prompt").at(-1),
    messages: () => of("message").map((m) => m.text),
  };
}

test("pure geometry: the AutoCAD linear axis, measures, text in the length unit, and the dimension's shape", () => {
  assert.equal(linearAxis([0, 0], [400, 30], [200, -80]), "x");
  assert.equal(linearAxis([0, 0], [400, 300], [500, 100]), "y");
  assert.equal(measure("linear", [0, 0], [400, 30], "x"), 400);
  assert.equal(measure("aligned", [0, 0], [3, 4], null), 5);
  assert.equal(measure("diameter", [0, 0], [3, 4], null), 10);
  assert.equal(foldDeg(200), 20);
  assert.equal(foldDeg(-90), 90);
  assert.equal(dimText({ kind: "linear", value: 400 }, "cm"), "40 cm");
  assert.match(dimText({ kind: "radius", value: 10 }, "mm"), /^R 10 mm$/);
  assert.match(dimText({ kind: "diameter", value: 20 }, "mm"), /^Ø 20 mm$/);
  const g = dimGeometry({ kind: "linear", axis: "x", a: [0, 0], b: [400, 30], at: [200, -80] });
  assert.deepEqual(g.line, [[0, -80], [400, -80]]);
  assert.equal(g.arrows.length, 2);
  assert.deepEqual(ringArea([[0, 0], [100, 0], [100, 50], [0, 50]]), { area: 5000, perimeter: 300 });
  assert.match(distWords([0, 0], [30, 40], "mm"), /Distance = 50 mm/);
});

test("the ops the commands send: XLINE kinds, Offset, the dimensions with anchors", () => {
  assert.deepEqual(xlineOp("horizontal", [1, 2]), { op: "AddConstructionLine", kind: "horizontal", point_mm: [1, 2] });
  const scene = { construction_lines: [XL] };
  const target = lineToOffset(scene, [10, 101], 5);
  assert.equal(target.lineId, 30);
  const off = offsetOp(target, [0, 200], 40);
  assert.equal(off.op, "AddConstructionLine");
  assert.equal(off.kind, "offset");
  assert.equal(off.distance_mm, 40);
  assert.deepEqual(dimensionOp("aligned", [0, 0], [1, 0], [0, 5], [2, null]), { op: "AddDimension", kind: "aligned", a_mm: [0, 0], b_mm: [1, 0], at_mm: [0, 5], anchor_a_id: 2, anchor_b_id: null });
  const rad = circleDimensionOp("radius", { centre: [0, 0], radius: 10, id: 2 }, [30, 0]);
  assert.equal(rad.kind, "radius");
  assert.equal(measure("radius", rad.a_mm, rad.b_mm, null), 10);
});

test("withoutAnnotations and the layers: hidden is view state, the scene keeps its identity while hidden", () => {
  const scene = { bars: [], construction_lines: [XL], dimensions: [DIM] };
  assert.deepEqual(Object.keys(withoutAnnotations(scene)), ["bars"]);
  const layers = createLayers(() => scene);
  assert.equal(layers.shown(), scene);
  assert.deepEqual(layers.get(), { construction: true });
  layers.set({ construction: false });
  assert.equal(layers.shown(), layers.shown()); // memoised: the osnap cache stays valid
  assert.equal(layers.shown().construction_lines, undefined);
  assert.throws(() => layers.set({ construction: "no" }));
  assert.throws(() => layers.set({ text: true }));
  assert.equal(annotationShapes(scene).length, 2);
});

test("the feature is listed and its commands are known; XLINE Hor sends ONE AddConstructionLine", async () => {
  assert.ok(API_FEATURES.includes("annotations"));
  const m = await mount();
  const names = m.ed.commands().map((c) => c.name);
  for (const n of ["xline", "offset", "dist", "measuregeom", "dimlinear", "dimaligned", "dimradius", "dimdiameter"]) assert.ok(names.includes(n), n);
  assert.equal(typeof m.ed.setLayers, "function");
  assert.equal(m.ed.setConstructionLines, undefined);
  assert.ok(m.ed.command("xline"));
  assert.deepEqual(m.prompt().options.map((o) => o.label), ["Hor", "Ver", "Ang", "Offset"]);
  assert.ok(!/xline|AddConstruction/.test(m.prompt().text));
  await m.ed.input({ option: "h" });
  await m.ed.input("0,120");
  assert.deepEqual(m.ops(), [[{ op: "AddConstructionLine", kind: "horizontal", point_mm: [0, 120] }]]);
  assert.equal(m.labels()[0], "Construction line");
  await m.ed.input("0,140"); // XLINE repeats until Enter
  assert.equal(m.ops().length, 2);
});

test("XLINE Ang takes degrees; two points give a two_point line", async () => {
  const m = await mount();
  m.ed.command("xline");
  await m.ed.input({ option: "a" });
  assert.equal(m.prompt().expects, "angle");
  await m.ed.input("30");
  await m.ed.input("0,0");
  assert.deepEqual(m.ops()[0], [{ op: "AddConstructionLine", kind: "angle", point_mm: [0, 0], angle_deg: 30 }]);
  const n = await mount();
  n.ed.command("xline");
  await n.ed.input("0,0");
  await n.ed.input("@100,100");
  assert.deepEqual(n.ops()[0], [{ op: "AddConstructionLine", kind: "two_point", point_mm: [0, 0], to_mm: [100, 100] }]);
});

test("DIMLINEAR: two snapped ends are anchored to their bars, the location, ONE AddDimension in the unit's words", async () => {
  const m = await mount({ lengthUnit: "cm" });
  m.ed.command("dimlinear");
  assert.match(m.prompt().text, /First extension line origin.*\(cm\)/);
  await m.click([-147, -248]); // snapped to the bar centres: the ends are anchored
  await m.click([153, -252]);
  assert.equal(m.prompt().text.includes("Dimension line location"), true);
  await m.ed.input({ point: [0, -350] });
  const [[op]] = m.ops();
  assert.equal(op.op, "AddDimension");
  assert.equal(op.kind, "linear");
  assert.deepEqual([op.a_mm, op.b_mm, op.at_mm], [[-150, -250], [150, -250], [0, -350]]);
  assert.deepEqual([op.anchor_a_id, op.anchor_b_id], [2, 3]);
  assert.ok(m.messages().some((t) => /Linear dimension placed: 30 cm/.test(t)), m.messages().join("|"));
  assert.equal(m.of("command").at(-1).phase, "end");
});

test("DIST and MEASUREGEOM report, and send nothing", async () => {
  const m = await mount();
  m.ed.command("dist");
  await m.ed.input("0,0");
  await m.ed.input("@30,40");
  assert.ok(m.messages().some((t) => /Distance = 50 mm/.test(t)));
  m.ed.command("measuregeom");
  await m.ed.input({ option: "a" });
  for (const p of ["0,0", "100,0", "100,50", "0,50"]) await m.ed.input(p);
  m.ed.finish();
  await tick(5);
  assert.ok(m.messages().some((t) => /Area = 5000 mm², Perimeter = 300 mm/.test(t)), m.messages().join("|"));
  assert.equal(m.ops().length, 0);
});

test("annotations are picked by the same selection, erased by the same Delete, and hidden ones are not picked", async () => {
  const m = await mount({}, { construction_lines: [XL], dimensions: [DIM] });
  m.ed.selectBy({ kind: "dimension" });
  const sel = m.ed.getSelection();
  assert.deepEqual(sel.items.map((i) => `${i.kind}:${i.id}`), ["dimension:31"]);
  assert.equal(sel.items[0].label, "Linear dimension 300 mm"); // words and a unit, no id
  m.ed.command("erase");
  await tick(10);
  assert.deepEqual(m.ops(), [[{ op: "Delete", entity_ids: [31], keep_parts: true }]]);
  m.ed.setLayers({ construction: false });
  m.ed.selectBy({ kind: "xline" });
  assert.deepEqual(m.ed.getSelection().items, []);
  assert.deepEqual(m.ed.getLayers(), { construction: false });
});
