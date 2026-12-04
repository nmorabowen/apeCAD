// Client API 5, feature "osnap" (ADR 0043 Errata 1, Proposed (prototype)): the running object
// snaps, the one-shot overrides, the hoop seats of a bar being placed, polar and object snap
// tracking with typed distances, ortho and polar excluding each other, construction lines to
// snap to, and a host's `getPoint`, all through the client's own tools. The oracles are the ops
// a counting transport receives and the events heard, never the client's DOM. Without the new
// options the client snaps as API 4 (`section-api5.test.mjs`, `section-drafting.test.mjs`).
import assert from "node:assert/strict";
import test from "node:test";

import { create, EVENTS, OSNAP_MODES } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const RING = [[-200, -300], [200, -300], [200, 300], [-200, 300]];
const corner = (id, x, y) => ({ entity_id: id, centre_mm: [x, y], diameter_mm: 20, designation: "Ø20" });

// A 400 x 600 face, four Ø20 corner bars at (±188, ±188) wrapped by a Ø12 hoop (id 9), and one
// Ø20 bar at (-150, -250). Applies are recorded and change nothing.
function host() {
  const applies = [];
  const scene = {
    section_faces: [{ entity_id: 1, role: "concrete", material: "C30", boundary: { kind: "ring", ring_mm: RING }, holes: [] }],
    bars: [corner(2, -150, -250), corner(4, -188, -188), corner(5, 188, -188), corner(6, 188, 188), corner(7, -188, 188)],
    hoops: [{ entity_id: 9, bar_ids: [4, 5, 6, 7], diameter_mm: 12 }],
  };
  const extra = {}; // what a test adds to the scene (the Construction layer)
  const send = async (req) => {
    if (req.action === "apply") applies.push(...(req.ops ?? [req.op]));
    if (req.action === "draft") return { ok: true, status: 200, revision: 1, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, revision: 1 + applies.length, scene: JSON.parse(JSON.stringify({ ...scene, ...extra })) };
  };
  send.transportVersion = 2;
  send.applies = applies;
  send.extra = extra;
  return send;
}

async function mount(opts = {}) {
  const listeners = {};
  const container = {
    children: [], tabIndex: -1,
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, f) { listeners[t] = f; }, removeEventListener(t) { delete listeners[t]; },
  };
  const transport = host();
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", ...opts });
  const canvas = container.children[0].children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  ed.setView({ scale: 1, panX: 400, panY: 300 }); // 1 px per mm, the origin in the canvas's middle
  const sp = ([x, y]) => [x + 400, 600 - (y + 300)];
  const move = (w) => { const [clientX, clientY] = sp(w); canvas.dispatchEvent({ type: "mousemove", clientX, clientY }); };
  const press = async (w) => {
    const [clientX, clientY] = sp(w);
    canvas.dispatchEvent({ type: "mousedown", button: 0, detail: 1, clientX, clientY });
    await tick();
  };
  const of = (type) => heard.filter(([t]) => t === type).map(([, p]) => p);
  return { ed, transport, listeners, move, press, of, cursor: () => of("cursor").at(-1), messages: () => of("message") };
}

const OSNAP = { drafting: { osnap: { on: true } } };
const near = (a, b, tol = 1e-6) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < tol, `${JSON.stringify(a)} near ${JSON.stringify(b)}`);

test("OSNAP_MODES names each mode once, with a label and a three-letter override", () => {
  assert.deepEqual(OSNAP_MODES.map((m) => m.key), ["END", "MID", "CEN", "QUA", "INT", "PER", "NEA", "BAR", "CVG", "HCO", "HLE"]);
  assert.ok(OSNAP_MODES.every((m) => typeof m.label === "string" && m.label !== m.mode));
  assert.ok(Object.isFrozen(OSNAP_MODES));
});

test("API 4 without the new keys: getDrafting and the cursor event keep their shapes", async () => {
  const m = await mount();
  assert.deepEqual(Object.keys(m.ed.getDrafting()), ["gridStepMm", "gridSnap", "gridOn", "ortho"]);
  m.ed.command("bar");
  m.move([196, -297]);
  assert.deepEqual(Object.keys(m.cursor()), ["world", "snap"]);
});

test("drafting osnap/polar/otrack: getDrafting carries them, and ortho and polar exclude each other", async () => {
  const m = await mount(OSNAP);
  assert.deepEqual(m.ed.getDrafting().osnap.on, true);
  assert.deepEqual(m.ed.getDrafting().polar, { on: false, incrementDeg: 45 });
  m.ed.setDrafting({ ortho: true });
  m.ed.setDrafting({ polar: { on: true, incrementDeg: 30 } });
  assert.equal(m.ed.getDrafting().ortho, false, "polar on turns ortho off");
  m.ed.setDrafting({ ortho: true });
  assert.equal(m.ed.getDrafting().polar.on, false, "ortho on turns polar off");
  assert.equal(m.of("drafting").at(-1).polar.incrementDeg, 30);
  assert.throws(() => m.ed.setDrafting({ ortho: true, polar: { on: true } }), /exclude each other/);
  assert.throws(() => m.ed.setDrafting({ osnap: { modes: ["endpoint", "apex"] } }), /setDrafting\.osnap\.modes/);
  assert.throws(() => m.ed.setDrafting({ polar: { incrementDeg: 0 } }), /incrementDeg/);
  assert.throws(() => create({ children: [] }, { drafting: { otrack: "yes" } }), /drafting\.otrack must be true or false/);
});

test("a running endpoint snap: marker mode, ids and tooltip in the cursor event; the bar lands on the corner", async () => {
  const m = await mount(OSNAP);
  m.ed.command("bar");
  m.move([196, -297]);
  const c = m.cursor();
  assert.deepEqual(c.snap, { mode: "endpoint", ids: [1] });
  assert.equal(c.tip, "Endpoint");
  near(c.world, [200, -300]);
  await m.press([196, -297]);
  assert.deepEqual(m.transport.applies.map((o) => [o.op, o.x_mm, o.y_mm]), [["AddBar", 200, -300]]);
  // F3 off (setDrafting): no snap; the grid takes the cursor.
  m.ed.setDrafting({ osnap: { on: false } });
  m.move([196, -297]);
  assert.equal(m.cursor().snap, null);
  near(m.cursor().world, [200, -300]); // the 50 mm grid
});

test("a typed override snaps the next point only, with the running snap off; one that finds nothing refuses the click", async () => {
  const m = await mount({ drafting: { osnap: { on: false }, gridSnap: false } });
  m.ed.command("bar");
  assert.deepEqual(await m.ed.input("MID"), { ok: true });
  assert.equal(m.messages().at(-1).code, "OSNAP_OVERRIDE");
  m.move([5, 296]);
  assert.equal(m.cursor().override, "midpoint");
  assert.deepEqual(m.cursor().snap, { mode: "midpoint", ids: [1] });
  await m.press([5, 296]);
  assert.deepEqual(m.transport.applies.at(-1), { op: "AddBar", x_mm: 0, y_mm: 300, designation: "Ø16" });
  m.move([5, 296]);
  assert.equal(m.cursor().snap, null, "used up");
  await m.ed.input("cen");
  m.move([60, 60]);
  await m.press([60, 60]);
  assert.equal(m.messages().at(-1).code, "OSNAP_NOT_FOUND");
  assert.equal(m.transport.applies.length, 1, "no bar placed");
  assert.deepEqual(m.ed.osnapOverride("NON"), { ok: true, override: null });
  assert.deepEqual(m.ed.osnapOverride("hello"), { ok: false });
});

test("hoop seats for a Ø16 bar: the corner seat holds the corner bar (refused); the leg seat places it tangent", async () => {
  const m = await mount(OSNAP);
  m.ed.command("bar"); // Ø16 by default
  m.move([-190, -190]);
  assert.equal(m.cursor().snap.mode, "hoopcorner");
  assert.deepEqual(m.cursor().snap.ids, [9, 4]);
  near(m.cursor().world, [-188 - 2 / Math.SQRT2, -188 - 2 / Math.SQRT2]);
  await m.press([-190, -190]);
  assert.equal(m.messages().at(-1).code, "BAR_OCCUPIED");
  assert.equal(m.transport.applies.length, 0);
  m.move([50, -183]);
  assert.equal(m.cursor().snap.mode, "hoopleg");
  assert.equal(m.cursor().tip, "Hoop leg");
  await m.press([50, -183]);
  const bar = m.transport.applies.at(-1);
  assert.equal(bar.op, "AddBar");
  near([bar.x_mm, bar.y_mm], [50, -190]);
});

test("polar at 45°: the cursor on the ray, its tooltip, and a typed distance along it", async () => {
  const m = await mount({ drafting: { osnap: { on: false }, gridSnap: false, polar: { on: true, incrementDeg: 45 } } });
  m.ed.command("polygon");
  await m.ed.input({ point: [0, 0] });
  m.move([180, 175]);
  const c = m.cursor();
  near(c.world, [177.5, 177.5]);
  assert.equal(c.tracking.polar.angleDeg, 45);
  assert.match(c.tip, /^Polar: 251 mm < 45°$/);
  await m.ed.input("100");
  const pts = m.of("prompt").at(-1).pointsMm;
  near(pts[1], [100 / Math.SQRT2, 100 / Math.SQRT2]);
});

test("object snap tracking: a hovered bar centre is acquired, the cursor aligns with it, a typed distance runs from it", async () => {
  const m = await mount({ drafting: { osnap: { on: true, modes: ["barcentre"] }, gridSnap: false, otrack: true } });
  m.ed.command("bar");
  m.move([-152, -252]);
  assert.equal(m.cursor().snap.mode, "barcentre");
  await tick(520);
  // The acquisition itself is a cursor event (no mouse move needed), and resting longer does not release it.
  assert.deepEqual(m.cursor().tracking.acquired, [{ point: [-150, -250], mode: "barcentre" }]);
  await tick(520);
  assert.equal(m.cursor().tracking.acquired.length, 1);
  m.move([60, -247]);
  const c = m.cursor();
  near(c.world, [60, -250]);
  assert.deepEqual(c.tracking.acquired, [{ point: [-150, -250], mode: "barcentre" }]);
  assert.deepEqual(c.tracking.guides, [{ from: [-150, -250], angleDeg: 0 }]);
  assert.match(c.tip, /^Bar centre: 210 mm < 0°$/);
  await m.ed.input("100");
  assert.deepEqual(m.transport.applies.at(-1), { op: "AddBar", x_mm: -50, y_mm: -250, designation: "Ø16" });
  m.ed.cancel(); // a new command starts with nothing acquired
  m.ed.command("bar");
  m.move([60, -247]);
  assert.equal(m.cursor().tracking, null);
});

test("the document's construction lines and dimensions are snapped to (feature annotations; setConstructionLines is gone)", async () => {
  const m = await mount({ drafting: { osnap: { on: true, modes: ["intersection", "endpoint"] } } });
  m.transport.extra.construction_lines = [{ entity_id: 30, through_mm: [0, -210], angle_deg: 0 }];
  m.transport.extra.dimensions = [{ entity_id: 31, kind: "linear", axis: "x", a_mm: [-200, -300], b_mm: [200, -300], at_mm: [0, -360], value_mm: 400 }];
  await m.ed.sync();
  m.ed.command("bar");
  m.move([-196, -207]);
  assert.equal(m.cursor().snap.mode, "intersection");
  near(m.cursor().world, [-200, -210]);
  m.move([197, -357]);
  assert.equal(m.cursor().snap.mode, "endpoint"); // the dimension line's end
  near(m.cursor().world, [200, -360]);
  assert.equal(m.ed.setConstructionLines, undefined);
  m.ed.setLayers({ construction: false }); // hidden: nothing of the layer is snapped to
  m.move([-196, -207]);
  assert.notEqual(m.cursor().snap?.mode, "intersection");
});

test("getPoint: a host's point resolved by the same snaps (hoop seats with barDiameterMm), typed, or cancelled", async () => {
  const m = await mount(OSNAP);
  const first = m.ed.getPoint({ barDiameterMm: 16 });
  m.move([50, -183]);
  assert.equal(m.cursor().snap.mode, "hoopleg");
  await m.press([50, -183]);
  const got = await first;
  near(got.point, [50, -190]);
  assert.deepEqual(got.snap, { mode: "hoopleg", ids: [9] });
  assert.equal(m.transport.applies.length, 0, "the client applies nothing for a host's point");
  const typed = m.ed.getPoint({ from: [10, 20] });
  await m.ed.input("@5,5");
  assert.deepEqual((await typed).point, [15, 25]);
  const dropped = m.ed.getPoint({});
  m.ed.cancel();
  assert.equal(await dropped, null);
  assert.throws(() => m.ed.getPoint({ from: [1] }), /getPoint\.from/);
});

test("with keys 'client', F3 toggles the running snap once the host has set osnap", async () => {
  const m = await mount({ keys: "client", chrome: undefined, ...OSNAP });
  m.listeners.keydown({ key: "F3", preventDefault() {}, target: null });
  assert.equal(m.ed.getDrafting().osnap.on, false);
  m.listeners.keydown({ key: "F10", preventDefault() {}, target: null });
  assert.equal(m.ed.getDrafting().polar.on, true);
});

test("the pick tools resolve through the same snaps: hoop and crosstie take bars, cover a face, a wall leg snapped ends", async () => {
  const m = await mount(OSNAP);
  m.ed.command("crosstie");
  await m.press([-189, -187]);
  await m.press([187, -189]);
  assert.deepEqual(m.transport.applies.map((o) => [o.op, o.bar_a_id, o.bar_b_id]), [["AddCrosstie", 4, 5]]);
  m.ed.command("hoop");
  for (const w of [[-150, -250], [188, -188], [188, 188], [-150, -250]]) await m.press(w);
  assert.deepEqual(m.transport.applies.at(-1).bar_ids, [2, 5, 6]);
  m.ed.command("cover");
  await m.press([0, 0]);
  assert.equal(m.transport.applies.at(-1).op, "SetCover");
  assert.equal(m.transport.applies.at(-1).face_id, 1);
  m.ed.command("wall-leg");
  await m.press([197, 297]);
  await m.press([-196, 296]);
  const leg = m.transport.applies.at(-1);
  assert.deepEqual([leg.op, leg.start_id?.xyz ?? leg.point_ids?.[0]?.xyz], [leg.op, [200, 300, 0]]);
});
