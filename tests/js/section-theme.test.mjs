// Client API 5, feature "theme" (ADR 0043, Proposed (prototype)): the `--apecad-*` roles, the
// dark table and ADR 0038's gates on the paper and dark canvases. The oracles: with no roles the
// painted colours are API 4's PALETTE; every ink role contrasts with its canvas; section.css
// ships the same dark values as canvas2d.js.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { API_FEATURES, create, DARK_THEME, mockTransport, THEME_ROLES } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { OVERLAY_TOKENS, OVERLAY_TOKENS_DARK, PALETTE, PALETTE_DARK } from "../../src/apeCAD/scratchpad/static/section/canvas2d.js";
import { checkTheme, readCssTheme, resolveTheme } from "../../src/apeCAD/scratchpad/static/section/section-theme.js";
import { contrastRatio, oklabDistance, simulateCvdHex } from "../../src/apeCAD/scratchpad/static/js/theme.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CSS = fs.readFileSync(path.resolve(HERE, "../../src/apeCAD/scratchpad/static/section/section.css"), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 2));

// The canvas colours a render used, in order: fillStyle and strokeStyle as each was set.
function painted(ed, root) {
  const used = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : () => {}),
    set: (t, k, v) => { if (k === "fillStyle" || k === "strokeStyle") used.push(v); t[k] = v; return true; },
  });
  const canvas = root.children.find((c) => c.className === "apecad-section-stage").children[0];
  canvas.getContext = () => ctx;
  ed.fitView();
  return used;
}

function mount(opts = {}) {
  const container = { children: [], appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, removeEventListener() {} };
  const ed = create(container, { transport: mockTransport(), ...opts });
  return { ed, root: container.children[0] };
}

const INK = ["concreteEdge", "steelEdge", "voidEdge", "legAxis", "coverRing", "centreRing", "rebar", "hoop", "crosstie", "circularTie", "selected", "ghost", "snap", "crossing", "warn", "originGlyph"];

test("the theme feature is listed, and every PALETTE key and overlay role is a --apecad-* role", () => {
  assert.ok(API_FEATURES.includes("theme"));
  assert.equal(Object.keys(THEME_ROLES).length, Object.keys(PALETTE).length + Object.keys(OVERLAY_TOKENS).length);
  assert.deepEqual(THEME_ROLES["--apecad-bg"], { palette: "bg" });
  assert.deepEqual(THEME_ROLES["--apecad-grid-minor"], { palette: "gridMinor" });
  assert.deepEqual(THEME_ROLES["--apecad-ink-edge"], { overlay: "--ink-edge" });
  assert.deepEqual(Object.keys(DARK_THEME).sort(), Object.keys(THEME_ROLES).sort());
});

test("with no roles defined the client paints with API 4's PALETTE, colour for colour", async () => {
  const a = mount(), b = mount({ theme: {} });
  await tick();
  assert.deepEqual(resolveTheme().palette, PALETTE);
  assert.deepEqual(resolveTheme().overlay, OVERLAY_TOKENS);
  const used = painted(a.ed, a.root);
  assert.equal(used[0], PALETTE.bg);
  assert.deepEqual(painted(b.ed, b.root), used);
  assert.ok(used.every((c) => Object.values(PALETTE).includes(c)), "only PALETTE colours");
});

test("setTheme(DARK_THEME) darkens the canvas, setTheme(null) gives the paper back; roles are refused by name", async () => {
  const m = mount();
  await tick();
  const paper = [...painted(m.ed, m.root)];
  const tokens = m.ed.setTheme(DARK_THEME);
  assert.equal(tokens["--apecad-bg"], PALETTE_DARK.bg);
  const dark = painted(m.ed, m.root);
  assert.equal(dark[0], PALETTE_DARK.bg);
  assert.ok(!dark.includes(PALETTE.bg));
  m.ed.setTheme(null);
  assert.deepEqual(painted(m.ed, m.root), paper);
  assert.throws(() => m.ed.setTheme({ "--apecad-nope": "#000" }), /unknown setTheme role "--apecad-nope"/);
  assert.throws(() => m.ed.setTheme({ "--apecad-bg": 3 }), /must be a CSS colour string/);
  assert.throws(() => create({ children: [] }, { theme: { "--pal-bg": "#000" } }), /unknown theme role "--pal-bg"/);
  assert.deepEqual(checkTheme(null), {});
});

test("the page's --apecad-* roles are read off the container, then the host's override them", () => {
  const node = { ownerDocument: { defaultView: { getComputedStyle: () => ({ getPropertyValue: (n) => (n === "--apecad-bg" ? " #101010 " : n === "--apecad-rebar" ? "#abcdef" : "") }) } } };
  const css = readCssTheme(node);
  assert.deepEqual(css, { "--apecad-bg": "#101010", "--apecad-rebar": "#abcdef" });
  const t = resolveTheme(css, { "--apecad-rebar": "#123456" });
  assert.equal(t.palette.bg, "#101010");
  assert.equal(t.palette.rebar, "#123456");
  assert.equal(t.palette.hoop, PALETTE.hoop);
  assert.deepEqual(readCssTheme({}), {});
});

// ADR 0038: strokes 2.2:1 on the canvas, text 4.5:1, semantic pairs 0.055 OKLab apart for
// normal, protan and deutan vision.
for (const [name, pal, overlay] of [["paper", PALETTE, OVERLAY_TOKENS], ["dark", PALETTE_DARK, OVERLAY_TOKENS_DARK]]) {
  test(`ADR 0038 contrast and CVD gates hold on the ${name} canvas`, () => {
    for (const role of INK) {
      const cr = contrastRatio(pal[role], pal.bg);
      assert.ok(cr >= 2.2, `${name} ${role} ${pal[role]} on ${pal.bg}: ${cr.toFixed(2)} < 2.2`);
    }
    for (const role of ["--ink-edge", "--ink-rebar", "--ink-concrete", "--ink-section-guide", "--accent", "--signal"]) {
      const cr = contrastRatio(overlay[role], pal.bg);
      assert.ok(cr >= 2.2, `${name} ${role} on the canvas: ${cr.toFixed(2)} < 2.2`);
    }
    for (const role of ["--text", "--muted"]) {
      const cr = contrastRatio(overlay[role], pal.bg);
      assert.ok(cr >= 4.5, `${name} ${role} on the canvas: ${cr.toFixed(2)} < 4.5`);
    }
    const pairs = [[pal.selected, pal.snap], [pal.rebar, pal.concreteEdge], [overlay["--accent"], overlay["--signal"]]];
    for (const [a, b] of pairs) {
      assert.ok(oklabDistance(a, b) >= 0.055, `${name} ${a} vs ${b}`);
      for (const mode of ["protan", "deutan"]) {
        const d = oklabDistance(simulateCvdHex(a, mode), simulateCvdHex(b, mode));
        assert.ok(d >= 0.055, `${name} ${mode} ${a} vs ${b}: ${d.toFixed(3)} < 0.055`);
      }
    }
  });
}

test("section.css ships the dark roles equal to canvas2d.js's tables", () => {
  const start = CSS.indexOf('[data-apecad-theme="dark"] {');
  assert.ok(start >= 0);
  const body = CSS.slice(CSS.indexOf("{", start) + 1, CSS.indexOf("}", start));
  const shipped = Object.fromEntries([...body.matchAll(/(--apecad-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  assert.deepEqual(shipped, { ...DARK_THEME });
});
