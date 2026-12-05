// Client API 5 feature "tint" (ADR 0043 Errata 8, Proposed (prototype)): a host colours the
// drawing by material name, on the scene apeCAD really sends (`tests/_select_scene.py`). The
// oracles: the counts equal a plain count of the scene's faces and bars by `material`; the tint
// sends nothing, emits nothing and changes no selection; it paints the `tint<i>` roles and only
// while it is set and no results overlay is shown; bad specs are refused by name.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { API_FEATURES, create, EVENTS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { PALETTE, PALETTE_DARK } from "../../src/apeCAD/scratchpad/static/section/canvas2d.js";
import { checkTint, createTint, TINT_SWATCHES } from "../../src/apeCAD/scratchpad/static/section/tint-feature.js";
import { contrastRatio, oklabDistance, simulateCvdHex } from "../../src/apeCAD/scratchpad/static/js/theme.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENE = JSON.parse(fs.readFileSync(path.resolve(HERE, "../fixtures/section_select/scene.json"), "utf8"));
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };

async function mount() {
  const requests = [];
  const send = async (req) => {
    if (req.action === "apply") requests.push(req);
    if (req.action === "draft") return { ok: true, status: 200, revision: 1, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, revision: 1, scene: JSON.parse(JSON.stringify(SCENE)), created_ids: [] };
  };
  send.transportVersion = 2;
  const container = { children: [], tabIndex: -1, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, removeEventListener() {} };
  const ed = create(container, { version: 2, transport: send, chrome: HOST_CHROME, keys: "host", selection: true });
  const canvas = container.children[0].children.find((c) => c.className === "apecad-section-stage").children[0];
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push(type));
  await tick();
  const used = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : () => {}),
    set: (t, k, v) => { if (k === "fillStyle" || k === "strokeStyle") used.push(v); t[k] = v; return true; },
  });
  canvas.getContext = () => ctx;
  const paint = () => { used.length = 0; ed.fitView(); return [...used]; };
  return { ed, requests, heard, paint };
}

// The oracle: a plain count of the scene's tintable objects by material name.
function plainCounts() {
  const by = new Map();
  const add = (name) => by.set(name, (by.get(name) ?? 0) + 1);
  for (const f of SCENE.concrete_faces) add(f.material);
  for (const f of SCENE.section_faces) if (f.role !== "void") add(f.material);
  for (const b of SCENE.bars) add(b.material ?? null);
  return by;
}

test("the feature is listed, with eight swatch roles on both canvases", () => {
  assert.ok(API_FEATURES.includes("tint"));
  assert.equal(TINT_SWATCHES, 8);
  for (let i = 0; i < 8; i++) assert.ok(PALETTE[`tint${i}`] && PALETTE_DARK[`tint${i}`]);
});

test("setTint counts what each group takes; unnamed takes the bars with no steel; getTint echoes", async () => {
  const m = await mount();
  const plain = plainCounts();
  const named = [...plain.keys()].filter((n) => n !== null);
  const out = m.ed.setTint({ groups: [{ names: [named[0]], swatch: 0 }, { names: named.slice(1), swatch: 1 }, { unnamed: true, swatch: 2 }] });
  assert.deepEqual(out.counts, [plain.get(named[0]), named.slice(1).reduce((s, n) => s + plain.get(n), 0), plain.get(null)]);
  assert.equal(out.unmatched, 0);
  const only = m.ed.setTint({ groups: [{ names: [named[0]], swatch: 3 }] });
  const total = [...plain.values()].reduce((a, b) => a + b, 0);
  assert.deepEqual(only, { counts: [plain.get(named[0])], unmatched: total - plain.get(named[0]) });
  assert.deepEqual(m.ed.getTint(), { groups: [{ names: [named[0]], unnamed: false, swatch: 3 }], ...only });
  m.ed.setTint(null);
  assert.equal(m.ed.getTint(), null);
});

test("the tint sends nothing, emits nothing and keeps the selection", async () => {
  const m = await mount();
  m.ed.setSelection([SCENE.bars[0].entity_id]);
  const before = m.ed.getSelection();
  const heard = m.heard.length;
  m.ed.setTint({ groups: [{ unnamed: true, swatch: 0 }] });
  m.ed.setTint(null);
  assert.equal(m.requests.length, 0);
  assert.equal(m.heard.length, heard);
  assert.deepEqual(m.ed.getSelection(), before);
});

test("it paints the tint roles only while set", async () => {
  const m = await mount();
  const plain = m.paint();
  assert.ok(!plain.includes(PALETTE.tint4));
  m.ed.setTint({ groups: [{ unnamed: true, swatch: 4 }, { names: ["C30"], swatch: 5 }] });
  const tinted = m.paint();
  assert.ok(tinted.includes(PALETTE.tint4) && tinted.includes(PALETTE.tint5));
  m.ed.setTint(null);
  assert.deepEqual(m.paint(), plain);
});

test("a shown overlay suspends the tint", async () => {
  const m = await mount();
  let shown = false;
  const t = createTint({ scene: () => m.ed.getScene(), suspended: () => shown });
  t.set({ groups: [{ unnamed: true, swatch: 0 }] });
  assert.equal(t.active(), true);
  shown = true;
  assert.equal(t.active(), false);
  assert.ok(t.get().counts[0] > 0, "the counts stay");
});

test("bad specs are refused by name", () => {
  assert.equal(checkTint(null), null);
  assert.throws(() => checkTint([]), /expected \{groups/);
  assert.throws(() => checkTint({ groups: [], by: "material" }), /unknown key "by"/);
  assert.throws(() => checkTint({ groups: [{ names: ["A"], swatch: 8 }] }), /swatch must be a whole number 0 to 7/);
  assert.throws(() => checkTint({ groups: [{ names: ["A"], swatch: 0 }, { names: ["A"], swatch: 1 }] }), /"A" is in groups\[0\] and groups\[1\]/);
  assert.throws(() => checkTint({ groups: [{ unnamed: true, swatch: 0 }, { unnamed: true, swatch: 1 }] }), /both take the unnamed bars/);
  assert.throws(() => checkTint({ groups: [{ names: [" "], swatch: 0 }] }), /non-blank names/);
});

// ADR 0038: each swatch 2.2:1 on its canvas; every two swatches 0.055 OKLab apart for normal
// vision, and each swatch and the next (the order a host hands them out) for protan and deutan.
for (const [name, pal] of [["paper", PALETTE], ["dark", PALETTE_DARK]]) {
  test(`the ${name} swatches pass ADR 0038's gates`, () => {
    const sw = [...Array(8).keys()].map((i) => pal[`tint${i}`]);
    for (const c of sw) assert.ok(contrastRatio(c, pal.bg) >= 2.2, `${name} ${c}`);
    for (let i = 0; i < 8; i++) {
      for (let j = i + 1; j < 8; j++) assert.ok(oklabDistance(sw[i], sw[j]) >= 0.055, `${name} ${sw[i]} vs ${sw[j]}`);
      const j = (i + 1) % 8;
      for (const mode of ["protan", "deutan"]) {
        const d = oklabDistance(simulateCvdHex(sw[i], mode), simulateCvdHex(sw[j], mode));
        assert.ok(d >= 0.055, `${name} ${mode} ${sw[i]} vs ${sw[j]}: ${d.toFixed(3)}`);
      }
    }
  });
}
