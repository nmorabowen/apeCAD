// Client API 5 features "selection", "grips" and "modify" (ADR 0043 Errata 2, Proposed
// (prototype)), through the client's own mouse and API: a click picks one object, Shift+click
// adds, a window takes what is wholly inside and a crossing what it touches, Shift+Space cycles
// the objects under the cursor, a double-click takes a template whole; the host's setSelection
// and selectBy never echo; Erase names what else goes and sends ONE transaction; the modify
// commands and grips each send ONE transaction; a template's part asks before it breaks; a hoop
// or crosstie is drawn by points with its corner bars in one transaction. The oracles are the
// requests a recording transport receives and the events heard, never the client's DOM.
import assert from "node:assert/strict";
import test from "node:test";

import { API_FEATURES, create, EVENTS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const RING = [[-200, -300], [200, -300], [200, 300], [-200, 300]];
const HOOP = [[-188, -188], [188, -188], [188, 188], [-188, 188]];
const bar = (id, x, y) => ({ entity_id: id, centre_mm: [x, y], diameter_mm: 20, designation: "Ø20" });

// A 400 x 600 face (1), a free Ø20 bar (2), four corner bars (4-7) wrapped by a hoop (9), a
// crosstie (10) from 4 to 5; the face, the corner bars and the hoop are template 20's.
// Applies are recorded and change nothing.
function host({ template = true } = {}) {
  const requests = [];
  const scene = {
    section_faces: [{ entity_id: 1, role: "concrete", material: "C28", boundary: { kind: "ring", ring_mm: RING }, holes: [] }],
    bars: [bar(2, -150, -250), bar(4, -188, -188), bar(5, 188, -188), bar(6, 188, 188), bar(7, -188, 188)],
    hoops: [{ entity_id: 9, bar_ids: [4, 5, 6, 7], diameter_mm: 12, designation: "Ø12", spacing_mm: 100, display_ring_mm: HOOP }],
    crossties: [{ entity_id: 10, bar_a_id: 4, bar_b_id: 5, designation: "Ø10", spacing_mm: 100, start_mm: [-188, -188], end_mm: [188, -188] }],
    templates: template ? [{ entity_id: 20, template: "rect_column", template_version: 1, child_ids: [1, 4, 5, 6, 7, 9], params: { center_mm: [0, 0], b_mm: 400 } }] : [],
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

async function mount(opts = {}, hostOpts = {}) {
  const container = {
    children: [], tabIndex: -1,
    appendChild(c) { this.children.push(c); return c; },
    addEventListener() {}, removeEventListener() {},
  };
  const transport = host(hostOpts);
  const asked = [];
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true, confirm: async (c) => { asked.push(c); return opts.answer ?? true; }, ...opts });
  const canvas = container.children[0].children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  ed.setView({ scale: 1, panX: 400, panY: 300 });
  const sp = ([x, y]) => ({ clientX: x + 400, clientY: 600 - (y + 300) });
  const fire = (type, w, extra = {}) => canvas.dispatchEvent({ type, button: 0, detail: 1, ...sp(w), ...extra });
  const click = async (w, extra = {}) => { fire("mousemove", w); fire("mousedown", w, extra); fire("mouseup", w, extra); await tick(); };
  const drag = async (a, b, extra = {}) => { fire("mousemove", a); fire("mousedown", a, extra); fire("mousemove", b, extra); fire("mouseup", b, extra); await tick(10); };
  const of = (type) => heard.filter(([t]) => t === type).map(([, p]) => p);
  const ops = () => transport.requests.map((r) => r.ops ?? [r.op]);
  return { ed, transport, asked, fire, click, drag, of, ops, heard, prompt: () => of("prompt").at(-1), messages: () => of("message").map((m) => m.text) };
}
const ids = (p) => p.items.map((i) => `${i.kind}:${i.id}`);

test("the features are listed, and without `selection` the client is API 4's", async () => {
  assert.ok(["selection", "grips", "modify"].every((f) => API_FEATURES.includes(f)));
  assert.ok(EVENTS.includes("selection"));
  const m = await mount({ selection: undefined });
  assert.equal(m.ed.getSelection, undefined);
  assert.ok(!m.ed.commands().some((c) => c.name === "move"));
  m.ed.command("bar");
  m.fire("mousemove", [10, 10]);
  assert.deepEqual(Object.keys(m.of("cursor").at(-1)), ["world", "snap"]);
  assert.deepEqual(m.of("selection"), []);
  assert.throws(() => create({ children: [], appendChild(c) { this.children.push(c); return c; } }, { selection: "yes" }), /selection must be true or false/);
});

test("a click picks one object on its own, Shift+click adds and removes, a click on nothing clears", async () => {
  const m = await mount();
  await m.click([-150, -250]);
  let sel = m.of("selection").at(-1);
  assert.deepEqual(sel.ids, [2]);
  assert.deepEqual(sel.items[0], { id: 2, kind: "bar", label: "Bar Ø20", template_id: null });
  assert.equal(sel.cause, "user");
  await m.click([0, 0], { shiftKey: true }); // inside the face: the face
  sel = m.of("selection").at(-1);
  assert.deepEqual(ids(sel), ["bar:2", "face:1"]);
  assert.equal(sel.items[1].template_id, 20);
  assert.equal(sel.items[1].label, "Concrete face C28");
  await m.click([-150, -250], { shiftKey: true });
  assert.deepEqual(ids(m.of("selection").at(-1)), ["face:1"]);
  await m.click([350, 0]);
  assert.deepEqual(m.of("selection").at(-1).ids, []);
  assert.equal(m.ops().length, 0, "picking sends nothing");
});

test("a window takes what is wholly inside, a crossing what it touches, each object on its own", async () => {
  const m = await mount();
  await m.drag([-170, -270], [-130, -230]); // left to right around bar 2
  assert.deepEqual(ids(m.of("selection").at(-1)), ["bar:2"]);
  await m.drag([-170, -170], [-210, -210]); // right to left over bar 4's corner: bar, hoop, crosstie, face
  assert.deepEqual(ids(m.of("selection").at(-1)).sort(), ["bar:4", "crosstie:10", "face:1", "hoop:9"]);
});

test("Shift+Space cycles what is under the cursor; the cursor event's pick says '1 of N'; the click takes it", async () => {
  const m = await mount();
  m.fire("mousemove", [-188, -188]);
  let pick = m.of("cursor").at(-1).pick;
  assert.equal(pick.index, 0);
  assert.equal(pick.kind, "bar");
  assert.match(pick.text, /^1 of \d+ · Bar Ø20 · Shift\+Space: next$/);
  assert.equal(m.ed.cycle(), true);
  pick = m.of("cursor").at(-1).pick;
  assert.equal(pick.index, 1);
  m.fire("mousedown", [-188, -188]);
  m.fire("mouseup", [-188, -188]);
  assert.deepEqual(m.of("selection").at(-1).ids, [pick.id]);
  assert.equal(m.of("selection").at(-1).items[0].kind, pick.kind);
});

test("a double-click on a template's part takes the template whole; on the concrete, the whole section", async () => {
  const m = await mount();
  m.fire("mousedown", [-188, 0]); m.fire("mouseup", [-188, 0]);
  m.fire("mousedown", [-188, 0], { detail: 2 }); m.fire("mouseup", [-188, 0], { detail: 2 });
  assert.deepEqual(ids(m.of("selection").at(-1)), ["template:20"]);
  m.fire("mousedown", [0, 250]); m.fire("mouseup", [0, 250]);
  m.fire("mousedown", [0, 250], { detail: 2 }); m.fire("mouseup", [0, 250], { detail: 2 });
  const whole = m.of("selection").at(-1);
  assert.equal(whole.whole, true);
  assert.ok(whole.ids.includes(20) && whole.ids.includes(2) && whole.ids.includes(10));
});

test("setSelection and selectBy set it for the host and never echo a selection event", async () => {
  const m = await mount();
  const a = m.ed.setSelection([2, 9]);
  assert.deepEqual(ids(a), ["bar:2", "hoop:9"]);
  assert.equal(a.cause, "host");
  assert.deepEqual(ids(m.ed.setSelection([20])), ["template:20"]);
  assert.deepEqual(m.ed.setSelection([2, 999]).missing, [999]);
  assert.equal(m.ed.setSelection({ whole: true }).whole, true);
  assert.equal(m.ed.selectBy({ kind: "bar" }).ids.length, 5);
  m.ed.setSelection([2]);
  assert.deepEqual(m.ed.selectBy({ similar: true }).ids.sort(), [2, 4, 5, 6, 7]);
  assert.ok(m.ed.selectBy({ all: true }).ids.length >= 8);
  assert.throws(() => m.ed.selectBy({ kind: "beam" }), /kind one of/);
  assert.throws(() => m.ed.setSelection("2"), /list of entity ids/);
  assert.deepEqual(m.of("selection"), [], "no echo");
  assert.deepEqual(m.ed.getSelection().ids.length >= 8, true);
});

test("Erase names what else goes (DELETE_DEPENDENTS), then sends ONE Delete with keep_parts", async () => {
  const m = await mount({}, { template: false });
  m.ed.setSelection([4]);
  m.ed.command("erase");
  await tick(10);
  assert.equal(m.asked.length, 1);
  assert.equal(m.asked[0].code, "DELETE_DEPENDENTS");
  assert.match(m.asked[0].message, /also removes the hoop that wraps it and the crosstie anchored on it/);
  assert.deepEqual(m.ops(), [[{ op: "Delete", entity_ids: [4], keep_parts: true }]]);
  assert.equal(m.transport.requests[0].label, "Erase");
  assert.ok(m.messages().some((t) => /^Deleted Bar Ø20; also removed/.test(t)));
  assert.equal(m.of("command").at(-1).phase, "end");
});

test("Erase without a confirm refuses by name; cancelled, nothing is sent", async () => {
  const bare = await mount({ confirm: undefined }, { template: false });
  bare.ed.setSelection([4]);
  bare.ed.command("erase");
  await tick(10);
  assert.equal(bare.ops().length, 0);
  assert.ok(bare.messages().some((t) => /Nothing was deleted/.test(t)));
  const no = await mount({ answer: false }, { template: false });
  no.ed.setSelection([4]);
  no.ed.command("erase");
  await tick(10);
  assert.equal(no.ops().length, 0);
});

test("an edit of a template's part asks once (EXPLODE_TEMPLATE) and explodes it in the same transaction", async () => {
  const m = await mount();
  m.ed.setSelection([6]);
  m.ed.command("erase");
  await tick(10);
  assert.equal(m.asked.length, 1);
  assert.equal(m.asked[0].code, "DELETE_DEPENDENTS");
  assert.match(m.asked[0].message, /breaks the template/);
  assert.deepEqual(m.ops(), [[{ op: "ExplodeSectionTemplate", template_id: 20 }, { op: "Delete", entity_ids: [6], keep_parts: true }]]);
  const f = await mount();
  f.ed.setSelection([1]);
  f.ed.command("move");
  await f.ed.input({ point: [0, 0] });
  await f.ed.input("@10,0");
  assert.equal(f.asked[0].code, "EXPLODE_TEMPLATE");
  assert.deepEqual(f.ops(), [[{ op: "ExplodeSectionTemplate", template_id: 20 }, { op: "Translate", entity_ids: [1], dx_mm: 10, dy_mm: 0 }]]);
});

test("Move noun-verb: Base point, then @dx,dy; ONE Translate; a template whole moves by its centre", async () => {
  const m = await mount();
  m.ed.setSelection([2]);
  assert.ok(m.ed.command("move"));
  assert.match(m.prompt().text, /^Move: Base point/);
  assert.equal(m.prompt().expects, "point");
  await m.ed.input({ point: [-150, -250] });
  assert.match(m.prompt().text, /Second point/);
  await m.ed.input("@100,0");
  assert.deepEqual(m.ops(), [[{ op: "Translate", entity_ids: [2], dx_mm: 100, dy_mm: 0 }]]);
  assert.equal(m.transport.requests[0].label, "Move");
  assert.equal(m.asked.length, 0);
  m.ed.setSelection([20]);
  m.ed.command("move");
  await m.ed.input({ point: [0, 0] });
  await m.ed.input({ point: [50, 25] });
  assert.deepEqual(m.ops()[1], [{ op: "EditSectionTemplate", template_id: 20, template_params: { center_mm: [50, 25], b_mm: 400 } }]);
});

test("Rotate takes a typed angle, Mirror two points, Array a spacing and a count, Copy repeats until Exit", async () => {
  const m = await mount();
  m.ed.setSelection([2]);
  m.ed.command("rotate");
  await m.ed.input("0,0");
  assert.equal(m.prompt().expects, "point-or-angle");
  await m.ed.input("90");
  m.ed.setSelection([2]);
  m.ed.command("mirror");
  await m.ed.input("0,0");
  await m.ed.input("0,100");
  m.ed.setSelection([2]);
  m.ed.command("array");
  await m.ed.input("0,0");
  await m.ed.input("@0,60");
  assert.match(m.prompt().text, /Number of items <3>/);
  await m.ed.input("4");
  m.ed.setSelection([2]);
  m.ed.command("copy");
  await m.ed.input("0,0");
  await m.ed.input("@50,0");
  await m.ed.input("@0,50");
  assert.deepEqual(m.prompt().options, [{ key: "x", label: "Exit" }]);
  await m.ed.input({ option: "x" });
  assert.deepEqual(m.ops(), [
    [{ op: "Rotate", entity_ids: [2], origin_x_mm: 0, origin_y_mm: 0, angle_deg: 90 }],
    [{ op: "Mirror", entity_ids: [2], ax_mm: 0, ay_mm: 0, bx_mm: 0, by_mm: 100 }],
    [{ op: "ArrayLinear", entity_ids: [2], dx_mm: 0, dy_mm: 60, copies: 3 }],
    [{ op: "ArrayLinear", entity_ids: [2], dx_mm: 50, dy_mm: 0, copies: 1 }],
    [{ op: "ArrayLinear", entity_ids: [2], dx_mm: 0, dy_mm: 50, copies: 1 }],
  ]);
  assert.equal(m.of("command").at(-1).phase, "end");
});

test("with nothing selected a modify command asks for objects; a click picks, Enter goes on", async () => {
  const m = await mount();
  m.ed.command("move");
  assert.match(m.prompt().text, /Select objects/);
  await m.click([-150, -250]);
  await m.ed.finish();
  assert.match(m.prompt().text, /Base point/);
  await m.ed.input("0,0");
  await m.ed.input("@0,10");
  assert.deepEqual(m.ops(), [[{ op: "Translate", entity_ids: [2], dx_mm: 0, dy_mm: 10 }]]);
});

test("grips: a bar's grip dragged moves it; a hoop corner must sit on a bar; dropped on one it re-routes", async () => {
  const m = await mount({}, { template: false });
  m.ed.setSelection([2]);
  await m.drag([-150, -250], [-100, -250]);
  assert.deepEqual(m.ops(), [[{ op: "Translate", entity_ids: [2], dx_mm: 50, dy_mm: 0 }]]);
  assert.equal(m.of("command").find((c) => c.phase === "start").name, "stretch");
  m.ed.setSelection([9]);
  await m.drag([188, 188], [100, 100]);
  assert.equal(m.ops().length, 1);
  assert.ok(m.messages().some((t) => /A hoop corner must sit on a bar: nothing changed\./.test(t)));
  m.ed.setSelection([9]);
  await m.drag([188, 188], [-150, -250]);
  assert.deepEqual(m.ops()[1], [{ op: "SetTieBars", tie_id: 9, bar_ids: [4, 5, 2, 7] }]);
});

test("a grip clicked (no drag) stays hot for a typed @dx,dy", async () => {
  const m = await mount({}, { template: false });
  m.ed.setSelection([2]);
  await m.click([-150, -250]);
  assert.match(m.prompt().text, /^Stretch: Stretch point for the bar/);
  await m.ed.input("@0,25");
  assert.deepEqual(m.ops(), [[{ op: "Translate", entity_ids: [2], dx_mm: 0, dy_mm: 25 }]]);
});

test("a right-click on a hoop corner grip names the grip; removeVertex re-routes the hoop", async () => {
  const m = await mount({}, { template: false });
  m.ed.setSelection([9]);
  m.fire("contextmenu", [188, 188], { button: 2 });
  const menu = m.of("contextmenu").at(-1);
  assert.deepEqual(menu.grip, { what: "hoop-corner", owner_id: 9, index: 2, at: [188, 188] });
  const res = await m.ed.removeVertex(menu.grip);
  assert.equal(res.ok, true);
  assert.deepEqual(m.ops(), [[{ op: "SetTieBars", tie_id: 9, bar_ids: [4, 5, 7] }]]);
  assert.equal((await m.ed.removeVertex({ owner_id: 99, index: 0 })).ok, false);
});

test("HP by points: corner bars of the bar size and the hoop in ONE transaction, said", async () => {
  const m = await mount({ params: { designation: "Ø20", hoop_designation: "Ø12" } }, { template: false });
  m.ed.command("hoop");
  for (const p of [[-100, 0], [100, 0], [100, 150], [-100, 150]]) await m.ed.input({ point: p });
  assert.deepEqual(m.prompt().options.map((o) => o.key), ["c", "u"]);
  await m.ed.input({ option: "c" });
  const [ops] = m.ops();
  assert.equal(m.transport.requests.length, 1);
  assert.deepEqual(ops.slice(0, 4).map((o) => [o.op, o.x_mm, o.y_mm, o.designation]), [["AddBar", -100, 0, "Ø20"], ["AddBar", 100, 0, "Ø20"], ["AddBar", 100, 150, "Ø20"], ["AddBar", -100, 150, "Ø20"]]);
  assert.deepEqual(ops[4].bar_ids, [{ $created: 0 }, { $created: 1 }, { $created: 2 }, { $created: 3 }]);
  assert.equal(ops[4].op, "AddHoop");
  assert.ok(m.messages().includes("Hoop Ø12 placed with 4 corner bars Ø20"));
});

test("CT by an existing bar and a point; HP and CT noun-verb with bars selected", async () => {
  const m = await mount({ params: { designation: "Ø16" } }, { template: false });
  m.ed.command("crosstie");
  await m.click([-150, -250]);
  await m.ed.input({ point: [50, -250] });
  assert.deepEqual(m.ops()[0], [{ op: "AddBar", x_mm: 50, y_mm: -250, designation: "Ø16" }, { op: "AddCrosstie", bar_a_id: 2, bar_b_id: { $created: 0 }, designation: "Ø10", spacing_mm: 150, hooks: "135-135" }]);
  m.ed.cancel();
  m.ed.setSelection([4, 5, 6, 7]);
  m.ed.command("hoop");
  await tick(10);
  assert.deepEqual(m.ops()[1], [{ op: "AddHoop", bar_ids: [4, 5, 6, 7], designation: "Ø10", spacing_mm: 150, hooks: "135" }]);
  m.ed.setSelection([2, 4]);
  m.ed.command("crosstie");
  await tick(10);
  assert.equal(m.ops()[2][0].op, "AddCrosstie");
});

test("after an edit the selection keeps what is still there (cause edit)", async () => {
  const m = await mount();
  await m.click([-150, -250]);
  m.ed.setSelection([20, 2]);
  await m.ed.applyOps([{ op: "Translate", entity_ids: [2], dx_mm: 1, dy_mm: 0 }]);
  assert.deepEqual(m.ed.getSelection().ids, [20, 2]);
});

test("a host's getPoint takes the click, not the selection (a click on an object answers the point)", async () => {
  const m = await mount();
  m.ed.setDrafting({ osnap: { on: true, modes: ["endpoint"] } });
  const asked = m.ed.getPoint({});
  await m.click([-150, -250]); // the free bar: a pick would select it
  const pt = await Promise.race([asked, tick(200).then(() => "no answer")]);
  assert.ok(Array.isArray(pt?.point ?? pt), JSON.stringify(pt));
  assert.deepEqual(m.of("selection"), []);
  assert.deepEqual(m.ed.getSelection().ids, []);
});
