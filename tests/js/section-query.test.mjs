// Client API 5 feature "query" (ADR 0043 Errata 7, Proposed (prototype)): `selectBy`'s forms
// (`where`, `similar` with match options, `invert`, `previous`, `related`) with the modes
// replace, add and remove, and the read-only `query` and `queryFields`, on the scene apeCAD
// really sends (`tests/_select_scene.py`). Oracles: `where {kinds: [k]}` is `{kind: k}`;
// `query(w)` is `selectBy({where: w})`; a rect_column of 3 x 3 bars has 4 corner and 4
// intermediate bars; add and remove are union and difference; invert twice is the identity;
// similar without `match` is the old `selectSimilar`; no form emits or sends.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { API_FEATURES, create, EVENTS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { barIndex, propsOf, queryFields } from "../../src/apeCAD/scratchpad/static/section/select-query.js";
import { SELECT_KINDS, selectSimilar } from "../../src/apeCAD/scratchpad/static/section/selection.js";
import { normalizeScene } from "../../src/apeCAD/scratchpad/static/section/transport.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAW = JSON.parse(fs.readFileSync(path.resolve(HERE, "../fixtures/section_select/scene.json"), "utf8"));
const SCENE = normalizeScene(RAW);
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const CORNERS = [8, 12, 16, 20], INTERMEDIATE = [10, 14, 18, 22], TEMPLATE_BARS = [...CORNERS, ...INTERMEDIATE].sort((a, b) => a - b);
const ALL_BARS = [...TEMPLATE_BARS, 28, 30, 40, 42];
const sorted = (a) => [...a].sort((x, y) => x - y);

async function mount() {
  const container = { children: [], tabIndex: -1, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, removeEventListener() {} };
  const requests = [];
  const transport = async (req) => {
    if (req.action === "apply") requests.push(req);
    if (req.action === "draft") return { ok: true, status: 200, revision: 1, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, revision: 1, scene: JSON.parse(JSON.stringify(RAW)), created_ids: [] };
  };
  transport.transportVersion = 2;
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true });
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  return { ed, requests, heard, selectionEvents: () => heard.filter(([t]) => t === "selection") };
}
const where = (all, kinds) => ({ where: kinds ? { kinds, all } : { all } });

test("the feature is listed; a bar's role and whether it is tied come from the scene", () => {
  assert.ok(API_FEATURES.includes("query"));
  const bars = barIndex(SCENE);
  const role = (r) => sorted([...bars].filter(([, b]) => b.role === r).map(([id]) => id));
  assert.deepEqual(role("corner"), CORNERS, "a rect_column of 3 x 3: four corner bars");
  assert.deepEqual(role("intermediate"), INTERMEDIATE, "and four intermediate ones");
  assert.deepEqual(role("web"), [40, 42], "the wall's bars, held by its leg only");
  assert.deepEqual(role("free"), [28, 30]);
  assert.deepEqual(sorted([...bars].filter(([, b]) => b.tied).map(([id]) => id)), TEMPLATE_BARS, "corners and crosstie ends");
  assert.deepEqual(propsOf(SCENE, { id: 28, kind: "bar" }), { size: "Ø16", material: "A706", role: "free", tied: false, template: null, x_mm: 600, y_mm: 100, inside: [], layer: "bar" });
  assert.deepEqual(propsOf(SCENE, { id: 24, kind: "crosstie" }), { size: "Ø10", spacing_mm: 150, hooks: "135-135", template: "rect_column", layer: "crosstie" });
  assert.deepEqual(propsOf(SCENE, { id: 6, kind: "face" }), { role: "outline", material: "C30", template: "rect_column", layer: "concrete" });
});

test("where {kinds: [k]} is {kind: k} for every kind, and query(w) is selectBy({where: w})", async () => {
  const m = await mount();
  for (const kind of SELECT_KINDS) {
    const byKind = m.ed.selectBy({ kind }).ids;
    assert.deepEqual(m.ed.selectBy(where([], [kind])).ids, byKind, kind);
    assert.deepEqual(m.ed.query({ kinds: [kind], all: [] }).ids, byKind, kind);
  }
  const cases = [
    [[{ prop: "material", op: "=", value: null }], ["bar"]],
    [[{ prop: "material", op: "=", value: "A706" }]],
    [[{ prop: "size", op: "in", value: ["Ø16", "Ø12"] }]],
    [[{ prop: "x_mm", op: "between", value: [50, 70] }]],
    [[{ prop: "inside", op: "=", value: 37 }]],
    [[{ prop: "template", op: "=", value: "rect_column" }]],
    [[{ prop: "spacing_mm", op: ">=", value: 150 }]],
    [[{ prop: "role", op: "!=", value: "free" }, { prop: "tied", op: "=", value: false }]],
  ];
  for (const [all, kinds] of cases) {
    const q = m.ed.query(kinds ? { kinds, all } : { all });
    assert.deepEqual(m.ed.selectBy(where(all, kinds)).ids, q.ids, JSON.stringify(all));
    assert.equal(q.count, q.ids.length);
  }
});

test("where reads the drawn objects: steel, size, place, face, template, spacing, role", async () => {
  const m = await mount();
  const q = (all, kinds) => sorted(m.ed.query(kinds ? { kinds, all } : { all }).ids);
  assert.deepEqual(q([{ prop: "material", op: "=", value: null }], ["bar"]), ALL_BARS.filter((id) => id !== 28), "the section's default steel");
  assert.deepEqual(q([{ prop: "material", op: "=", value: "A706" }]), [28]);
  assert.deepEqual(q([{ prop: "size", op: "=", value: "Ø16" }]), [28, 30]);
  assert.deepEqual(q([{ prop: "x_mm", op: "between", value: [50, 70] }]), [8, 20, 22]);
  assert.deepEqual(q([{ prop: "inside", op: "=", value: 6 }]), TEMPLATE_BARS);
  assert.deepEqual(q([{ prop: "inside", op: "=", value: 37 }]), [40, 42]);
  assert.deepEqual(q([{ prop: "role", op: "=", value: "corner" }]), CORNERS);
  assert.deepEqual(q([{ prop: "role", op: "in", value: ["web", "free"] }]), [28, 30, 40, 42]);
  assert.deepEqual(q([{ prop: "spacing_mm", op: "=", value: 150 }]), [23, 24, 25], "hoops and crossties");
  assert.deepEqual(q([{ prop: "hooks", op: "=", value: "135" }]), [23]);
  assert.deepEqual(q([{ prop: "material", op: "=", value: "C25" }]), [37]);
  assert.deepEqual(q([{ prop: "role", op: "=", value: "outline" }], ["face"]), [6, 37]);
  const t = m.ed.query({ all: [{ prop: "template", op: "=", value: "rect_column" }] });
  assert.deepEqual(t.by_kind, { bar: 8, face: 1, hoop: 1, crosstie: 2, cover: 1 });
  assert.deepEqual(m.ed.query({ kinds: ["template"], all: [] }).ids, [1]);
});

test("where and query are refused by name; query reads and changes nothing", async () => {
  const m = await mount();
  assert.throws(() => m.ed.query({ all: [{ prop: "colour", op: "=", value: 1 }] }), /query: unknown property "colour"/);
  assert.throws(() => m.ed.query({ all: [{ prop: "size", op: "~", value: 1 }] }), /unknown operator "~" for size/);
  assert.throws(() => m.ed.query({ all: [{ prop: "x_mm", op: "<", value: "a" }] }), /x_mm < takes a number/);
  assert.throws(() => m.ed.query({ all: [{ prop: "x_mm", op: "between", value: [1] }] }), /between takes \[low, high\]/);
  assert.throws(() => m.ed.query({ kinds: ["beam"] }), /where.kinds must list kinds/);
  assert.throws(() => m.ed.query({ any: [] }), /unknown where key "any"/);
  assert.throws(() => m.ed.selectBy({ where: [] }), /selectBy: where must be/);
  assert.throws(() => m.ed.selectBy({ kind: "bar", mode: "xor" }), /mode must be one of replace, add, remove/);
  assert.throws(() => m.ed.selectBy({ similar: true, match: ["colour"] }), /similar's match must list size, material/);
  assert.throws(() => m.ed.selectBy({ related: "near" }), /related must be one of held, holding, template/);
  m.ed.setSelection([8]);
  m.ed.query({ all: [] });
  m.ed.queryFields("bar");
  assert.deepEqual(m.ed.getSelection().ids, [8]);
  assert.equal(m.selectionEvents().length, 0);
  assert.equal(m.requests.length, 0);
});

test("queryFields lists each property, its type and the values the scene holds with their counts", async () => {
  const m = await mount();
  const f = Object.fromEntries(m.ed.queryFields("bar").map((x) => [x.prop, x]));
  assert.deepEqual(Object.keys(f), ["size", "material", "role", "tied", "template", "x_mm", "y_mm", "inside", "layer"]);
  assert.deepEqual(f.size.values, [{ value: "Ø12", count: 2 }, { value: "Ø16", count: 2 }, { value: "Ø20", count: 8 }]);
  assert.deepEqual(f.material, { prop: "material", type: "text", values: [{ value: null, count: 11 }, { value: "A706", count: 1 }] });
  assert.deepEqual(f.role.values, [{ value: "corner", count: 4 }, { value: "free", count: 2 }, { value: "intermediate", count: 4 }, { value: "web", count: 2 }]);
  assert.equal(f.x_mm.type, "length");
  assert.deepEqual(f.inside, { prop: "inside", type: "face", values: [{ value: 6, count: 8 }, { value: 37, count: 2 }] });
  assert.deepEqual(queryFields(SCENE, "circular").map((x) => x.prop), ["size", "spacing_mm", "template", "layer"]);
  assert.throws(() => m.ed.queryFields("beam"), /queryFields: unknown kind "beam"/);
});

test("modes: add is the union, remove the difference; each answer says how many the form found", async () => {
  const m = await mount();
  m.ed.setSelection([28]);
  let out = m.ed.selectBy({ where: { all: [{ prop: "role", op: "=", value: "corner" }] }, mode: "add" });
  assert.deepEqual(sorted(out.ids), [...CORNERS, 28]);
  assert.equal(out.found, 4);
  out = m.ed.selectBy({ kind: "bar", mode: "add" });
  assert.deepEqual(sorted(out.ids), ALL_BARS);
  out = m.ed.selectBy({ where: { all: [{ prop: "inside", op: "=", value: 6 }] }, mode: "remove" });
  assert.deepEqual(sorted(out.ids), [28, 30, 40, 42]);
  assert.equal(out.found, 8);
  out = m.ed.selectBy({ kind: "hoop" });
  assert.deepEqual(out.ids, [23], "replace is the default");
  assert.equal(m.selectionEvents().length, 0, "selectBy never emits");
});

test("invert twice is the identity; invert takes everything pickable but the selection", async () => {
  const m = await mount();
  for (const ids of [[8], [8, 23, 37], [6, 24, 28, 40]]) {
    m.ed.setSelection(ids);
    const once = m.ed.selectBy({ invert: true });
    assert.ok(!once.ids.some((id) => ids.includes(id)));
    assert.deepEqual(sorted(m.ed.selectBy({ invert: true }).ids), sorted(ids));
  }
  m.ed.setSelection([1]); // the template, whole: its parts are not taken by invert
  assert.ok(!m.ed.selectBy({ invert: true }).ids.some((id) => TEMPLATE_BARS.includes(id)));
});

test("similar without match is the old selectSimilar; match narrows by size, role, steel and template", async () => {
  const m = await mount();
  for (const ids of [[8], [28], [23], [24, 40], [6], [1], [26, 38]]) {
    const refs = m.ed.setSelection(ids).items.map((i) => ({ id: i.id, kind: i.kind }));
    assert.deepEqual(m.ed.selectBy({ similar: true }).ids, selectSimilar(SCENE, refs).map((r) => r.id), JSON.stringify(ids));
  }
  m.ed.setSelection([8]);
  assert.deepEqual(sorted(m.ed.selectBy({ similar: true, match: ["size", "role"] }).ids), CORNERS);
  m.ed.setSelection([10]);
  assert.deepEqual(sorted(m.ed.selectBy({ similar: true, match: ["role"] }).ids), INTERMEDIATE);
  m.ed.setSelection([28]);
  assert.deepEqual(m.ed.selectBy({ similar: true, match: ["material"] }).ids, [28]);
  m.ed.setSelection([30]);
  assert.deepEqual(sorted(m.ed.selectBy({ similar: true, match: ["material", "size"] }).ids), [30]);
  assert.deepEqual(sorted(m.ed.selectBy({ similar: true, match: [] }).ids), ALL_BARS, "kind alone");
  m.ed.setSelection([8]);
  assert.deepEqual(sorted(m.ed.selectBy({ similar: true, match: ["template"] }).ids), TEMPLATE_BARS);
  m.ed.setSelection([24]);
  assert.deepEqual(sorted(m.ed.selectBy({ similar: true, match: ["spacing", "hooks"] }).ids), [24, 25]);
});

test("previous takes the set the last change replaced or cleared", async () => {
  const m = await mount();
  m.ed.setSelection([8, 12]);
  m.ed.selectBy({ kind: "hoop" });
  assert.deepEqual(m.ed.selectBy({ previous: true }).ids, [8, 12]);
  assert.deepEqual(m.ed.selectBy({ previous: true }).ids, [23], "one level: back and forth");
  m.ed.setSelection([]);
  assert.deepEqual(m.ed.selectBy({ previous: true, mode: "add" }).ids, [23]);
});

test("related: the bars the ties hold, the ties that hold the bars, the parts of the template", async () => {
  const m = await mount();
  m.ed.setSelection([23]);
  assert.deepEqual(sorted(m.ed.selectBy({ related: "held" }).ids), CORNERS);
  m.ed.setSelection([24, 25]);
  assert.deepEqual(sorted(m.ed.selectBy({ related: "held" }).ids), INTERMEDIATE);
  m.ed.setSelection([10]);
  assert.deepEqual(m.ed.selectBy({ related: "holding" }).ids, [24]);
  m.ed.setSelection([8, 14]);
  assert.deepEqual(sorted(m.ed.selectBy({ related: "holding" }).ids), [23, 25]);
  m.ed.setSelection([28]);
  assert.deepEqual(m.ed.selectBy({ related: "holding" }).ids, [], "a free bar: nothing holds it");
  m.ed.setSelection([8]);
  const t = m.ed.selectBy({ related: "template" });
  assert.deepEqual(sorted(t.ids), [6, 8, 10, 12, 14, 16, 18, 20, 22, 23, 24, 25, 26]);
  m.ed.setPickFilter(["face"]);
  m.ed.setSelection([8]);
  assert.equal(m.ed.selectBy({ related: "template" }).ids.length, 13, "related names relations: the filter does not apply");
});
