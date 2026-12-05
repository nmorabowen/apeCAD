// Client API 5, feature "engine" (ADR 0043, Proposed (prototype)): the create options a host
// that owns its frame passes, the command surface (`commands`, `command`, `input`, `finish`,
// `cancel`), the events, the view and drafting accessors, and `applyOps` as one transaction over
// transport v2. The oracles: the requests a counting transport receives, and the events heard;
// never the client's DOM. API 4's suites run unmodified beside this one.
import assert from "node:assert/strict";
import test from "node:test";

import { API_FEATURES, API_VERSION, create, EVENTS, mockTransport } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";

const tick = () => new Promise((r) => setTimeout(r, 2));
const RING = [[0, 0], [400, 0], [400, 600], [0, 600]];

// A host that owns the document and speaks transport v2 when `v2`: each request is recorded;
// `apply` with `ops` is one request (one transaction), with `op` one op.
function host({ v2 = true, refuse = null } = {}) {
  const st = { revision: 1, bars: [], nextId: 10 };
  const requests = [];
  const scene = () => ({
    section_faces: [{ entity_id: 1, role: "concrete", material: "C30", boundary: { kind: "ring", ring_mm: RING }, holes: [] }],
    bars: st.bars.map((b) => ({ ...b })),
  });
  const add = (op) => {
    if (op.op === "AddBar") st.bars.push({ id: st.nextId, centre_mm: [op.x_mm, op.y_mm], diameter_mm: 16 });
    return st.nextId++;
  };
  const send = async (req) => {
    requests.push(JSON.parse(JSON.stringify(req)));
    if (req.action === "apply") {
      const ops = req.ops ?? [req.op];
      if (refuse && ops.some((o) => o.op === refuse)) return { ok: false, status: 422, error: { code: "REFUSED", message: `${refuse} is refused here` } };
      const ids = ops.map(add);
      st.revision += 1;
      return { ok: true, status: 200, revision: st.revision, created_id: ids.at(-1), ...(req.ops ? { created_ids: ids } : {}), scene: scene() };
    }
    if (req.action === "draft") return { ok: true, status: 200, revision: st.revision, draft: { schema: "apeCAD.section-draft", version: 2 } };
    if (req.action === "scene" || req.action === "undo" || req.action === "redo") return { ok: true, status: 200, revision: (st.revision += req.action === "scene" ? 0 : 1), scene: scene() };
    return { ok: false, status: 422, error: { code: "REFUSED", message: `no ${req.action}` } };
  };
  if (v2) send.transportVersion = 2;
  send.requests = requests;
  send.applies = () => requests.filter((r) => r.action === "apply");
  return send;
}

const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };

function mount(opts = {}) {
  const listeners = {};
  const container = {
    children: [], tabIndex: -1,
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, f) { listeners[t] = f; }, removeEventListener(t) { delete listeners[t]; },
  };
  const ed = create(container, { version: 2, transport: host(), chrome: HOST_CHROME, keys: "host", ...opts });
  const root = container.children[0];
  const canvas = root.children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  const fire = (evt) => canvas.dispatchEvent(evt);
  return { ed, root, canvas, container, listeners, heard, fire, of: (type) => heard.filter(([t]) => t === type).map(([, p]) => p) };
}

test("API 5 is additive: API_VERSION is 5 once API_FEATURES lists engine, theme, osnap, selection, grips, modify, then annotations, pickfilter, query, tint, frozen", () => {
  assert.equal(API_VERSION, 5); // Errata 3: the last feature landed
  assert.deepEqual([...API_FEATURES], ["engine", "theme", "osnap", "selection", "grips", "modify", "annotations", "pickfilter", "query", "tint"]); // Errata 1, 2, 3, 7, 8
  assert.ok(Object.isFrozen(API_FEATURES));
  assert.deepEqual([...EVENTS], ["prompt", "command", "cursor", "view", "drafting", "message", "transaction", "contextmenu", "selection"]);
});

test("every chrome part off: the root is bare, with no toolbar, sidebar or bottom row; keys 'host' listens to no key", async () => {
  const m = mount();
  await tick();
  assert.match(m.root.className, /apecad-section-bare/);
  assert.deepEqual(m.root.children.map((c) => c.className), ["apecad-section-stage"]);
  assert.equal(m.container.tabIndex, -1, "the container is never made tabbable");
  assert.equal(m.listeners.keydown, undefined, "no key listener on the container");
  // The default keeps API 4: tabbable, its key listener, the bottom row.
  const d = mount({ chrome: undefined, keys: undefined });
  assert.equal(d.container.tabIndex, 0);
  assert.equal(typeof d.listeners.keydown, "function");
  assert.ok(d.root.children.some((c) => c.className === "apecad-section-bottom"));
  assert.throws(() => mount({ keys: "both" }), /keys "both" is not supported/);
  assert.throws(() => mount({ chrome: { menu: false } }), /unknown chrome option "menu"/);
  assert.throws(() => mount({ lengthUnit: "yd" }), /lengthUnit "yd" is not supported/); // ft is a unit since setLengthUnit
});

test("on() refuses an unknown event by name; its off() stops the listener", () => {
  const m = mount();
  assert.throws(() => m.ed.on("selectionchange", () => {}), /unknown event "selectionchange"/);
  let n = 0;
  const off = m.ed.on("drafting", () => { n += 1; });
  m.ed.setDrafting({ ortho: true });
  off();
  m.ed.setDrafting({ ortho: false });
  assert.equal(n, 1);
});

test("commands() lists the draw tools by name and title; command(name) arms one, an unknown name is false", async () => {
  const m = mount();
  await tick();
  const names = m.ed.commands().map((c) => c.name);
  assert.ok(!names.includes("select"));
  for (const n of ["rect", "polygon", "circle", "hole", "bar", "bar-row", "hoop", "crosstie", "cover", "delete"]) assert.ok(names.includes(n), n);
  assert.deepEqual(m.ed.commands().find((c) => c.name === "polygon").options, [{ key: "c", label: "Close" }, { key: "u", label: "Undo" }]);
  assert.equal(m.ed.command("nope"), false);
  assert.equal(m.ed.command("polygon"), true);
  assert.deepEqual(m.of("command").at(-1), { name: "polygon", title: "Polygon", phase: "start", ended: null });
  const p = m.of("prompt").at(-1);
  assert.equal(p.command, "polygon");
  assert.equal(p.step, "click the first point, or type x,y (mm)");
  assert.equal(p.inProgress, false);
  assert.deepEqual(p.options, []);
});

test("a typed polygon in inches: prompts name the unit, bare numbers are inches, and Close commits ONE apply with its label", async () => {
  const t = host();
  const m = mount({ transport: t, lengthUnit: "in" });
  await tick();
  m.ed.command("polygon");
  assert.match(m.of("prompt").at(-1).text, /\(in\)/);
  await m.ed.input("0,0");
  await m.ed.input("10,0");
  await m.ed.input("@0,10");
  const p = m.of("prompt").at(-1);
  assert.equal(p.points, 3);
  assert.deepEqual(p.pointsMm, [[0, 0], [254, 0], [254, 254]], "the placed points, mm");
  assert.equal(p.inProgress, true);
  assert.deepEqual(p.options.map((o) => o.label), ["Close", "Undo"]);
  assert.equal(t.applies().length, 0);
  await m.ed.input({ option: "c" });
  const applies = t.applies();
  assert.equal(applies.length, 1, "one user action, one transport apply");
  assert.equal(applies[0].transport_version, 2);
  assert.equal(applies[0].label, "Polygon");
  assert.equal(applies[0].ops.length, 1);
  assert.deepEqual(applies[0].ops[0].point_ids.map((p) => p.xyz), [[0, 0, 0], [254, 0, 0], [254, 254, 0]]);
  const txn = m.of("transaction").at(-1);
  assert.equal(txn.kind, "apply");
  assert.equal(txn.label, "Polygon");
  assert.equal(txn.ops.length, 1);
});

test("input({point}) is a typed point in mm; finish() ends the tool (finished), cancel() drops it (cancelled)", async () => {
  const t = host();
  const m = mount({ transport: t });
  await tick();
  m.ed.command("bar");
  await m.ed.input({ point: [100, 150] });
  assert.deepEqual(t.applies().at(-1).ops, [{ op: "AddBar", x_mm: 100, y_mm: 150, designation: "Ø16" }]);
  await m.ed.finish();
  assert.deepEqual(m.of("command").at(-1), { name: "bar", title: "Bar", phase: "end", ended: "finished" });
  assert.equal(m.of("prompt").at(-1).command, null);
  m.ed.command("rect");
  m.ed.cancel();
  assert.deepEqual(m.of("command").at(-1), { name: "rect", title: "Rectangle", phase: "end", ended: "cancelled" });
  const bad = await m.ed.input({ point: [1] });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "INVALID_ARGUMENT");
});

test("applyOps sends ONE v2 apply carrying every op and the label; a v1 transport gets them op by op", async () => {
  const t = host();
  const m = mount({ transport: t });
  await tick();
  const ops = [{ op: "AddBar", x_mm: 50, y_mm: 50, designation: "Ø16" }, { op: "AddBar", x_mm: 350, y_mm: 50, designation: "Ø16" }];
  const res = await m.ed.applyOps(ops, { label: "Two bars" });
  assert.equal(res.ok, true);
  assert.equal(t.applies().length, 1);
  assert.deepEqual(t.applies()[0], { transport_version: 2, action: "apply", ops, label: "Two bars" });
  assert.deepEqual(m.of("transaction").at(-1).created_ids, [10, 11]);
  assert.deepEqual(m.ed.getScene().bars.map((b) => b.id), [10, 11]);

  const v1 = host({ v2: false });
  const n = mount({ transport: v1 });
  await tick();
  const r1 = await n.ed.applyOps(ops, { label: "Two bars" });
  assert.equal(r1.transaction, false);
  assert.deepEqual(v1.applies().map((r) => Object.keys(r).sort()), [["action", "op"], ["action", "op"]]);
  assert.equal((await m.ed.applyOps([])).error.code, "INVALID_ARGUMENT");
  assert.equal((await m.ed.applyOps(ops, { label: 7 })).error.code, "INVALID_ARGUMENT");
});

test("a refused commit is a `message` event (error, with the host's code) and no transaction", async () => {
  const t = host({ refuse: "AddBar" });
  const m = mount({ transport: t });
  await tick();
  m.ed.command("bar");
  const before = m.of("transaction").length;
  await m.ed.input("10,10");
  assert.deepEqual(m.of("message").at(-1), { level: "error", text: "AddBar is refused here", code: "REFUSED" });
  assert.equal(m.of("transaction").length, before);
  await m.ed.input("10 parsecs");
  assert.equal(m.of("message").at(-1).code, "UNREADABLE_INPUT");
});

test("cursor, view and drafting events; getView/setView; getDrafting/setDrafting refuse what they do not know", async () => {
  const m = mount();
  await tick();
  m.ed.fitView();
  const v = m.of("view").at(-1);
  assert.deepEqual(Object.keys(v), ["scale", "panX", "panY", "width", "height"]);
  assert.deepEqual(m.ed.getView(), v);
  m.fire({ type: "wheel", clientX: 200, clientY: 200, deltaY: -1, preventDefault() {} });
  assert.ok(m.of("view").at(-1).scale > v.scale);
  m.ed.setView({ scale: 2, panX: 10, panY: 20 });
  assert.deepEqual(m.of("view").at(-1), { ...m.ed.getView(), scale: 2, panX: 10, panY: 20 });
  assert.throws(() => m.ed.setView({ width: 3 }), /unknown key "width"/);
  assert.throws(() => m.ed.setView({ scale: 0 }), /greater than 0/);

  m.fire({ type: "mousemove", clientX: 30, clientY: 560 });
  const c = m.of("cursor").at(-1);
  assert.equal(c.world.length, 2);
  m.fire({ type: "mouseleave" });
  assert.deepEqual(m.of("cursor").at(-1), { world: null, snap: null });

  assert.deepEqual(m.ed.getDrafting(), { gridStepMm: 50, gridSnap: true, gridOn: true, ortho: false });
  assert.deepEqual(m.ed.setDrafting({ gridStepMm: 25, ortho: true }), { gridStepMm: 25, gridSnap: true, gridOn: true, ortho: true });
  assert.deepEqual(m.of("drafting").at(-1), { gridStepMm: 25, gridSnap: true, gridOn: true, ortho: true });
  assert.throws(() => m.ed.setDrafting({ snapAll: true }), /unknown setDrafting key "snapAll"/);
  // Feature "osnap" reads `osnap` as an object {on, modes} (ADR 0043 Errata 1).
  assert.throws(() => m.ed.setDrafting({ osnap: true }), /setDrafting\.osnap true is not an object of on, modes/);
  assert.throws(() => m.ed.setDrafting({ gridStepMm: 0 }), /gridStepMm must be a grid step/);
  const d = mount({ drafting: { gridStepMm: 10, ortho: true } });
  assert.deepEqual(d.ed.getDrafting(), { gridStepMm: 10, gridSnap: true, gridOn: true, ortho: true });
});

test("right-click: idle it is the host's `contextmenu` event; with keys 'host' one the host took is not finished again", async () => {
  const m = mount();
  await tick();
  m.ed.fitView();
  let prevented = false;
  m.fire({ type: "contextmenu", clientX: 40, clientY: 50, preventDefault() { prevented = true; } });
  assert.ok(prevented);
  const menu = m.of("contextmenu").at(-1);
  assert.equal(menu.x, 40);
  assert.equal(menu.y, 50);
  assert.equal(menu.world.length, 2);
  m.ed.command("bar");
  m.fire({ type: "contextmenu", defaultPrevented: true, clientX: 40, clientY: 50, preventDefault() {} });
  assert.notEqual(m.of("command").at(-1).phase, "end", "the host's right-click is the host's alone");
  m.fire({ type: "contextmenu", clientX: 40, clientY: 50, preventDefault() {} });
  await tick();
  assert.deepEqual(m.of("command").at(-1), { name: "bar", title: "Bar", phase: "end", ended: "finished" });
});

test("thickness typed in cm is stored in mm; the message names the unit; readOnly refuses input and applyOps", async () => {
  const m = mount({ lengthUnit: "cm" });
  await tick();
  m.ed.command("wall-chain");
  await m.ed.input("t");
  assert.match(m.of("prompt").at(-1).text, /^Thickness \(cm\) <25>/);
  assert.equal(m.of("prompt").at(-1).expects, "length", "a bare number now is the thickness, not a distance");
  await m.ed.input("30");
  assert.deepEqual(m.of("message").at(-1), { level: "info", text: "Thickness = 30 cm", code: "THICKNESS" });
  assert.equal(m.ed.getParam("thickness_mm"), 300, "a host reads the value by name, never from the text");
  const r = mount({ readOnly: true, transport: mockTransport(), version: 1 });
  assert.equal((await r.ed.input("1,1")).error.code, "READ_ONLY");
  assert.equal((await r.ed.applyOps([{ op: "AddBar" }])).error.code, "READ_ONLY");
  assert.equal(r.ed.command("bar"), false);
});

test("confirm is asked before Explode; a refusal keeps the template", async () => {
  const asked = [];
  const t = host();
  const m = mount({ transport: t, chrome: { sidebar: false }, confirm: async (q) => { asked.push(q.code); return false; } });
  await tick();
  const explode = m.root.children[0].children.find((b) => b.dataset?.action === "explode");
  explode.dispatchEvent({ type: "click" });
  await tick();
  assert.deepEqual(asked, ["EXPLODE_TEMPLATE"]);
  assert.equal(t.applies().length, 0);
  assert.throws(() => mount({ confirm: true }), /confirm must be a function/);
});

test("httpTransport sends v2 only when asked to: {transportVersion: 2} marks it, v1 bodies are unchanged", async () => {
  const bodies = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return { json: async () => ({ ok: true, status: 200, document: { ops: [] }, redo: [], scene: {} }) };
  };
  try {
    const { httpTransport } = await import("../../src/apeCAD/scratchpad/static/section/apecad-section.js");
    const v1 = httpTransport("/t");
    assert.equal(v1.transportVersion, undefined);
    await v1({ transport_version: 2, action: "apply", ops: [{ op: "A" }, { op: "B" }], label: "x" });
    assert.deepEqual(bodies.at(-1), { transport_version: 1, action: "apply", document: null, redo: [], op: { op: "A" } });
    const v2 = httpTransport("/t", { transportVersion: 2 });
    assert.equal(v2.transportVersion, 2);
    await v2({ transport_version: 2, action: "apply", ops: [{ op: "A" }, { op: "B" }], label: "Two" });
    assert.deepEqual(bodies.at(-1), { transport_version: 2, action: "apply", document: null, redo: [], ops: [{ op: "A" }, { op: "B" }], label: "Two" });
    await v2({ action: "apply", op: { op: "C" } });
    assert.deepEqual(bodies.at(-1).transport_version, 1);
  } finally {
    globalThis.fetch = saved;
  }
});
