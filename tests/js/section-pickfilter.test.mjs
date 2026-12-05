// Client API 5 feature "pickfilter" (ADR 0043 Errata 7, Proposed (prototype)), through the
// client's own mouse and API, on the scene apeCAD really sends (`tests/_select_scene.py`: a
// rect_column of 3 x 3 bars, two free bars, a wall with two bars in its leg). With a class left
// out, no click, hover, Shift+Space, window, crossing, Ctrl+A, similar or invert takes it; the
// filter changes no selection, sends nothing, emits nothing and moves no snap; at All (null) the
// client is API 5's as it was. The oracles are the requests a recording transport receives and
// the events heard, never the client's DOM.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { API_FEATURES, create, EVENTS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { checkPickFilter, PICK_CLASSES, PICK_CLASS_NAMES } from "../../src/apeCAD/scratchpad/static/section/select-filter.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENE = JSON.parse(fs.readFileSync(path.resolve(HERE, "../fixtures/section_select/scene.json"), "utf8"));
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const VOID = { entity_id: 90, label: null, role: "void", material: null, boundary: { kind: "ring", ring_mm: [[150, 250], [250, 250], [250, 350], [150, 350]] }, holes: [] };
const TEMPLATE_BARS = [8, 10, 12, 14, 16, 18, 20, 22], ALL_BARS = [...TEMPLATE_BARS, 28, 30, 40, 42];

function host(extra = {}) {
  const requests = [];
  const scene = { ...SCENE, ...extra };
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
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true, confirm: async () => true, ...opts });
  const canvas = container.children[0].children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  ed.setView({ scale: 0.5, panX: 50, panY: 20 });
  const sp = ([x, y]) => ({ clientX: x * 0.5 + 50, clientY: 600 - (y * 0.5 + 20) });
  const fire = (type, w, more = {}) => canvas.dispatchEvent({ type, button: 0, detail: 1, ...sp(w), ...more });
  const click = async (w, more = {}) => { fire("mousemove", w); fire("mousedown", w, more); fire("mouseup", w, more); await tick(); };
  const dbl = async (w) => { fire("mousedown", w); fire("mouseup", w); fire("mousedown", w, { detail: 2 }); fire("mouseup", w, { detail: 2 }); await tick(); };
  const drag = async (a, b, more = {}) => { fire("mousemove", a); fire("mousedown", a, more); fire("mousemove", b, more); fire("mouseup", b, more); await tick(10); };
  const of = (type) => heard.filter(([t]) => t === type).map(([, p]) => p);
  return { ed, transport, fire, click, dbl, drag, of, heard, sp, last: () => of("selection").at(-1) };
}
const kinds = (p) => [...new Set(p.items.map((i) => i.kind))].sort();
const sorted = (a) => [...a].sort((x, y) => x - y);

test("the feature is listed; classes map to the layers apeCAD draws; unknown classes are refused by name", async () => {
  assert.ok(API_FEATURES.includes("pickfilter"));
  assert.deepEqual(PICK_CLASS_NAMES, ["bar", "hoop", "crosstie", "circular", "face", "opening", "leg", "cover", "xline", "dimension"]);
  assert.deepEqual([...PICK_CLASSES.face], ["concrete", "steel"]);
  assert.deepEqual([...PICK_CLASSES.opening], ["void"]);
  assert.equal(checkPickFilter(null), null);
  assert.equal(checkPickFilter([...PICK_CLASS_NAMES].reverse()), null, "every class is All");
  assert.deepEqual([...checkPickFilter(["hoop", "bar", "bar"])], ["bar", "hoop"]);
  const m = await mount();
  assert.deepEqual(m.ed.getPickFilter(), { classes: [...PICK_CLASS_NAMES], all: true });
  assert.throws(() => m.ed.setPickFilter(["bar", "beam"]), /unknown class "beam", expected one of bar, hoop/);
  assert.throws(() => m.ed.setPickFilter("bar"), /expected a list of classes or null/);
  assert.deepEqual(m.ed.getPickFilter().all, true, "a refusal changes nothing");
  const noApi = await mount({ selection: undefined });
  assert.equal(noApi.ed.setPickFilter, undefined, "API 4 without selection: no filter");
});

test("setting the filter changes no selection, sends nothing and emits nothing", async () => {
  const m = await mount();
  m.ed.setSelection([23, 8]);
  const before = m.heard.length;
  assert.deepEqual(m.ed.setPickFilter(["bar"]), { classes: ["bar"], all: false });
  assert.deepEqual(m.ed.getSelection().ids, [23, 8]);
  assert.deepEqual(m.ed.setPickFilter([]), { classes: [], all: false });
  assert.deepEqual(m.ed.setPickFilter(null), { classes: [...PICK_CLASS_NAMES], all: true });
  assert.equal(m.heard.length, before, "no event");
  assert.equal(m.transport.requests.length, 0, "no revision");
});

test("Bars only: a click takes the bar, a click on the concrete takes nothing and says the filter left it out", async () => {
  const m = await mount();
  m.ed.setPickFilter(["bar"]);
  await m.click([60, 60]);
  assert.deepEqual(m.last().ids, [8]);
  assert.equal(m.last().filtered >= 1, true, "the hoop, crosstie, cover or face under the bar were left out");
  await m.click([120, 400]); // inside the face, on no bar
  assert.deepEqual(m.last().ids, []);
  assert.equal(m.last().filtered, 1);
  const n = m.of("selection").length;
  await m.click([120, 400]);
  assert.equal(m.of("selection").length, n + 1, "said again although nothing changed");
  assert.deepEqual(m.last(), { ids: [], items: [], whole: false, cause: "user", filtered: 1 });
});

test("Bars only: a crossing over a corner takes the bar alone; a window round the column its eight bars", async () => {
  const m = await mount();
  await m.drag([80, 80], [40, 40]); // right to left: all touched
  assert.ok(kinds(m.last()).includes("hoop"), "at All the crossing takes the hoop too");
  m.ed.setPickFilter(["bar"]);
  await m.drag([80, 80], [40, 40]);
  assert.deepEqual(m.last().ids, [8]);
  await m.drag([-20, -20], [420, 620]); // left to right round the column
  assert.deepEqual(sorted(m.last().ids), TEMPLATE_BARS);
  assert.deepEqual(kinds(m.last()), ["bar"]);
  m.ed.setPickFilter(["hoop", "crosstie"]);
  await m.drag([-20, -20], [420, 620]);
  assert.deepEqual(sorted(m.last().ids), [23, 24, 25]);
});

test("Bars only: the hover leaves out what the filter does, so Shift+Space has nothing to cycle", async () => {
  const m = await mount();
  m.fire("mousemove", [60, 60]);
  assert.ok(m.of("cursor").at(-1).pick.count >= 2, "at All, several objects lie under a corner bar");
  m.ed.setPickFilter(["bar"]);
  m.fire("mousemove", [61, 61]);
  assert.equal(m.of("cursor").at(-1).pick, null);
  assert.equal(m.ed.cycle(), false);
  m.ed.setPickFilter(["hoop", "crosstie", "bar"]);
  m.fire("mousemove", [60, 60]);
  const pick = m.of("cursor").at(-1).pick;
  assert.ok(pick.count >= 2 && pick.count < 5);
});

test("Ctrl+A, selectBy all, similar and invert honour the filter; kind and setSelection do not", async () => {
  const m = await mount();
  m.ed.setPickFilter(["bar"]);
  const all = m.ed.selectBy({ all: true });
  assert.deepEqual(sorted(all.ids), ALL_BARS);
  assert.equal(all.found, 12);
  assert.ok(all.filtered > 0);
  m.ed.setSelection([8]);
  assert.deepEqual(sorted(m.ed.selectBy({ invert: true }).ids), ALL_BARS.filter((id) => id !== 8));
  assert.deepEqual(m.ed.selectBy({ kind: "hoop" }).ids, [23]);
  assert.deepEqual(m.ed.selectBy({ similar: true }).ids, [], "a hoop's similar objects are hoops, left out");
  assert.deepEqual(m.ed.setSelection([25]).ids, [25]);
  m.ed.setPickFilter(["face"]);
  assert.deepEqual(kinds(m.ed.selectBy({ all: true })), ["face"]);
});

test("a double-click with a filter takes the template's parts that pass it, not the template", async () => {
  const m = await mount();
  m.ed.setPickFilter(["bar"]);
  await m.dbl([200, 60]);
  assert.deepEqual(sorted(m.last().ids), TEMPLATE_BARS);
  assert.equal(m.last().whole, false);
  m.ed.setPickFilter(["bar", "face"]);
  await m.dbl([120, 400]); // the concrete: the section's bars and faces, not "whole"
  assert.deepEqual(kinds(m.last()), ["bar", "face"]);
  assert.equal(m.last().whole, false);
});

test("Openings are their own class: a void face is picked with opening, never with face", async () => {
  const m = await mount({}, { section_faces: [...SCENE.section_faces, VOID] });
  m.ed.setPickFilter(["opening"]);
  await m.click([200, 300]);
  assert.deepEqual(m.last().ids, [90]);
  m.ed.setPickFilter(["face"]);
  await m.click([200, 300]);
  assert.deepEqual(m.last().ids, [6]);
  assert.deepEqual(sorted(m.ed.selectBy({ all: true }).ids), [6, 37]);
});

test("at All the client is API 5's: the same events with no filter as after a filter set and cleared", async () => {
  const run = async (prepare) => {
    const m = await mount();
    prepare(m.ed);
    await m.click([60, 60]);
    await m.click([340, 300], { shiftKey: true });
    await m.drag([80, 80], [40, 40]);
    await m.drag([-20, -20], [420, 620]);
    await m.dbl([200, 60]);
    m.fire("mousemove", [60, 60]);
    return { sel: m.of("selection"), pick: m.of("cursor").at(-1).pick, similar: m.ed.selectBy({ similar: true }), all: m.ed.selectBy({ all: true }) };
  };
  const plain = await run(() => {});
  const cleared = await run((ed) => { ed.setPickFilter(["bar"]); ed.setPickFilter(null); });
  assert.deepEqual(cleared, plain);
  assert.ok(plain.sel.every((p) => !("filtered" in p)), "no `filtered` key at All");
});

test("the filter moves no snap: the osnap twin reads the same with and without it", async () => {
  const twin = async (classes) => {
    const m = await mount({ drafting: { osnap: { on: true }, gridSnap: false } });
    m.ed.setPickFilter(classes);
    m.ed.command("bar");
    m.fire("mousemove", [63, 58]);
    m.fire("mousemove", [338, 302]);
    return m.of("cursor");
  };
  assert.deepEqual(await twin(["dimension"]), await twin(null));
});

test("pickAt: the object a drop lands on, by the filter or by kinds; show paints it as the hover", async () => {
  const m = await mount();
  const at = (w) => [w[0] * 0.5 + 50, 600 - (w[1] * 0.5 + 20)];
  assert.deepEqual(m.ed.pickAt(...at([60, 60])), { id: 8, kind: "bar" });
  assert.deepEqual(m.ed.pickAt(...at([120, 400])), { id: 6, kind: "face" });
  assert.equal(m.ed.pickAt(...at([1500, 300])), null);
  assert.deepEqual(m.ed.pickAt(...at([120, 400]), { kinds: ["bar"] }), null);
  assert.deepEqual(m.ed.pickAt(...at([62, 62]), { kinds: ["hoop"] }).kind, "hoop");
  m.ed.setPickFilter(["face"]);
  assert.deepEqual(m.ed.pickAt(...at([60, 60])), { id: 6, kind: "face" });
  assert.deepEqual(m.ed.pickAt(...at([60, 60]), { kinds: ["bar"] }), { id: 8, kind: "bar" }, "kinds overrides the filter");
  const before = m.heard.length;
  assert.deepEqual(m.ed.pickAt(...at([600, 100]), { kinds: ["bar"], show: true }), { id: 28, kind: "bar" });
  assert.equal(m.ed.pickAt(null), null);
  assert.equal(m.heard.length, before, "no event");
  assert.equal(m.transport.requests.length, 0);
  assert.throws(() => m.ed.pickAt("a", 2), /clientX and clientY numbers/);
});

test("Esc after the cursor crossed what the filter leaves out reports no filtered pick", async () => {
  const m = await mount();
  m.ed.setPickFilter(["bar"]);
  m.fire("mousemove", [120, 400]); // over the face, on no bar: the hover leaves the face out
  m.fire("mousemove", [200, 300]);
  const n = m.of("selection").length;
  m.ed.cancel();
  assert.equal(m.of("selection").length, n, "an empty selection cleared again says nothing");
  await m.click([60, 60]);
  assert.deepEqual(m.last().ids, [8]);
  m.fire("mousemove", [120, 400]);
  m.ed.cancel();
  assert.deepEqual(m.last().ids, []);
  assert.equal(m.last().filtered, 0, "Esc is no filtered pick");
});
