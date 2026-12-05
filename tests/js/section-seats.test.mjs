// Seats at the bar's own size, sticky guide corners, one-shape commands and a free dimension
// location (client API 5 features "osnap", "modify" and "annotations"; ADR 0043 Errata 4,
// Proposed (prototype)). Regressions of the API 5 engineer drive: a hoop drawn by points skewed
// by an edge point near a cover guide's corner, Ø20 corner bars seated on a Ø16 guide, REC
// staying armed after its rectangle, and DIMLINEAR's location pulled onto a perpendicular foot.
// The oracles are the requests a recording transport receives; never the client's DOM.
import assert from "node:assert/strict";
import test from "node:test";

import { create, EVENTS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { findSnap, geometryOf, insetRing } from "../../src/apeCAD/scratchpad/static/section/osnap.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const RING = [[-300, -200], [300, -200], [300, 200], [-300, 200]];
const rect = (h, v) => [[-h, -v], [h, -v], [h, v], [-h, v]];
// SetCover's guide for cover 40, tie Ø10, bar Ø16: the bar centres 58 mm in.
const GUIDE = { entity_id: 5, face_id: 1, cover_mm: 40, tie_diameter_mm: 10, bar_diameter_mm: 16, bar_centre_inset_mm: 58, cover_ring_mm: rect(260, 160), bar_centre_ring_mm: rect(242, 142), reason: null, label: null };
const near = (a, b, eps = 1e-6) => Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;

function host(extra = {}) {
  const requests = [];
  const scene = { section_faces: [{ entity_id: 1, role: "concrete", material: "C35", boundary: { kind: "ring", ring_mm: RING }, holes: [] }], cover_guides: [GUIDE], bars: [], ...extra };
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
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true, confirm: async () => true, drafting: { osnap: { on: true } }, ...opts });
  const canvas = container.children[0].children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  ed.setView({ scale: 1, panX: 400, panY: 300 });
  const sp = ([x, y]) => ({ clientX: x + 400, clientY: 600 - (y + 300) });
  const fire = (type, w) => canvas.dispatchEvent({ type, button: 0, detail: 1, ...sp(w) });
  const click = async (w) => { fire("mousemove", w); fire("mousedown", w); fire("mouseup", w); await tick(5); };
  const of = (type) => heard.filter(([t]) => t === type).map(([, p]) => p);
  return { ed, transport, click, of, ops: () => transport.requests.map((r) => r.ops ?? [r.op]) };
}

test("insetRing: a mitred inward offset of either orientation, null when it collapses", () => {
  assert.ok(insetRing(rect(260, 160), 20).every((p, i) => near(p, rect(240, 140)[i])));
  const cw = rect(260, 160).slice().reverse();
  assert.ok(insetRing(cw, 20).every((p, i) => near(p, rect(240, 140).slice().reverse()[i])));
  assert.equal(insetRing(rect(10, 10), 20), null);
});

test("geometryOf: the guide's bar-centre ring follows the size of the bar being placed", () => {
  const scene = { cover_guides: [GUIDE] };
  const ringOf = (geo) => geo.guides[1].ring;
  assert.deepEqual(ringOf(geometryOf(scene)), rect(242, 142)); // no seat: the guide's own ring, unchanged
  assert.deepEqual(ringOf(geometryOf(scene, [], { barD: 16, tieD: 10 })), rect(242, 142));
  assert.ok(ringOf(geometryOf(scene, [], { barD: 20, tieD: 10 })).every((p, i) => near(p, rect(240, 140)[i])));
  assert.ok(ringOf(geometryOf(scene, [], { barD: 25, tieD: 12 })).every((p, i) => near(p, rect(235.5, 135.5)[i])));
  assert.ok(ringOf(geometryOf(scene, [], { barD: 20, tieD: null })).every((p, i) => near(p, rect(240, 140)[i]))); // the guide's tie
});

test("findSnap: a seat pick takes a cover guide's corner from twice the aperture, ahead of its edge", () => {
  const geo = geometryOf({ cover_guides: [GUIDE] });
  const modes = new Set(["endpoint", "cover"]);
  const cursor = [-236.6, -142]; // 5.4 mm along the edge from the corner; the aperture is 5 mm at scale 2
  assert.deepEqual(findSnap(geo, cursor, 2, modes).point, [-236.6, -142]); // as before: the edge point
  const s = findSnap(geo, cursor, 2, modes, null, 10, null, true);
  assert.deepEqual([s.point, s.mode], [[-242, -142], "cover"]);
  assert.equal(findSnap(geo, [-230, -142], 2, modes, null, 10, null, true).point[0], -230); // beyond twice: the edge
});

test("HP by points: Ø20 corner bars seat at the Ø20 guide corners, one transaction, near-corner clicks taken as corners", async () => {
  const m = await mount(); // scale 1: the aperture is 10 mm, a guide corner holds from 20 mm
  m.ed.setParam("designation", "Ø20");
  m.ed.command("hoop");
  for (const c of [[-225, -140], [240, -125], [225, 140], [-240, 125]]) await m.click(c); // 15 mm along an edge from each corner
  await m.click([-236, -140]);
  const [ops] = m.ops();
  assert.equal(ops.length, 5, JSON.stringify(ops));
  const bars = ops.filter((o) => o.op === "AddBar");
  assert.ok(bars.every((b, i) => near([b.x_mm, b.y_mm], rect(240, 140)[i])), JSON.stringify(bars));
  assert.ok(bars.every((b) => b.designation === "Ø20"));
  assert.equal(ops[4].op, "AddHoop");
});

test("REC and CIRCLE end after one shape with feature modify; Z then reaches the host", async () => {
  const m = await mount();
  m.ed.command("rect");
  await m.ed.input({ point: [-100, -100] });
  await m.ed.input({ point: [100, 100] });
  assert.equal(m.ops().length, 1);
  const ends = m.of("command").filter((c) => c.phase === "end");
  assert.deepEqual([ends.at(-1).name, ends.at(-1).ended], ["rect", "finished"]);
  assert.equal(m.of("prompt").at(-1).command, null);
  m.ed.command("circle");
  await m.ed.input({ point: [0, 0] });
  await m.ed.input({ point: [50, 0] });
  assert.deepEqual([m.ops().length, m.of("command").at(-1).phase, m.of("prompt").at(-1).command], [2, "end", null]);
});

test("REC stays armed without feature modify (API 4 behaviour)", async () => {
  const m = await mount({ selection: false, drafting: undefined });
  m.ed.command("rect");
  await m.ed.input({ point: [-100, -100] });
  await m.ed.input({ point: [100, 100] });
  assert.equal(m.of("prompt").at(-1).command, "rect");
});

test("DIMLINEAR: the location is where it is clicked, not a perpendicular foot from the second origin", async () => {
  const xl = { entity_id: 30, through_mm: [0, 0], angle_deg: 90, label: null };
  const m = await mount({ drafting: { gridSnap: false, osnap: { on: true, modes: ["endpoint", "perpendicular", "intersection"] } } }, { construction_lines: [xl] });
  m.ed.command("dimlinear");
  await m.ed.input({ point: [-300, 200] });
  await m.ed.input({ point: [300, 200] });
  await m.click([2, 240]); // hovering the vertical construction line, 40 mm above the edge
  const [[op]] = m.ops();
  assert.equal(op.op, "AddDimension");
  assert.deepEqual(op.at_mm, [2, 240], JSON.stringify(op));
});

test("findSnap: a hoop's corner seat keeps its corner against a guide ring of another bar size", () => {
  const guide = { ...GUIDE, bar_diameter_mm: 20, bar_centre_inset_mm: 60, bar_centre_ring_mm: rect(240, 140) };
  const bars = rect(240, 140).map(([x, y], i) => ({ entity_id: 10 + i, centre_mm: [x, y], diameter_mm: 20 }));
  const scene = { cover_guides: [guide], bars, hoops: [{ entity_id: 20, bar_ids: [10, 11, 12, 13], diameter_mm: 10 }] };
  const geo = geometryOf(scene, [], { barD: 16, tieD: null });
  const modes = new Set(["endpoint", "cover", "hoopcorner", "hoopleg", "barcentre"]);
  const seat = [240 + Math.SQRT2, 140 + Math.SQRT2]; // a Ø16 bar tangent in the Ø20 corner bar's bend
  const s = findSnap(geo, [seat[0] + 0.3, seat[1] + 0.3], 1, modes, null, 10, 8, true);
  assert.equal(s.mode, "hoopcorner", JSON.stringify(s));
  assert.ok(!geo.ends.some((p) => near(p, [242, 142])), "the Ø16 ring's corners are not endpoints");
});

test("HP by points: a click on the Ø16 guide's own corner seats a Ø20 corner bar at the Ø20 corner, not the Ø16 endpoint", async () => {
  const m = await mount(); // GUIDE is drawn for Ø16; the corners clicked are the Ø16 ring's own
  m.ed.setParam("designation", "Ø20");
  m.ed.command("hoop");
  for (const c of rect(242, 142)) await m.click(c);
  await m.click([-242, -142]);
  const [ops] = m.ops();
  const bars = ops.filter((o) => o.op === "AddBar");
  assert.equal(bars.length, 4, JSON.stringify(ops));
  assert.ok(bars.every((b, i) => near([b.x_mm, b.y_mm], rect(240, 140)[i])), JSON.stringify(bars));
});

test("findSnap: placing Ø20 on a Ø16 guide, the guide's own corner is no endpoint and the Ø20 seat wins", () => {
  const geo = geometryOf({ cover_guides: [GUIDE] }, [], { barD: 20, tieD: 10 });
  const s = findSnap(geo, [242, 142], 1, new Set(["endpoint", "cover", "nearest"]), null, 10, null, true);
  assert.equal(s.mode, "cover", JSON.stringify(s));
  assert.ok(near(s.point, [240, 140]), JSON.stringify(s));
  assert.ok(!geo.ends.some((p) => near(p, [242, 142])));
});
