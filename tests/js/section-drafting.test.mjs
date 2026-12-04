// AutoCAD-style drawing in the 2-D section client (apeSection#438; owner feedback #436, #437).
// Oracles, each named by the card:
// - the grid step, set by the status-row control and by `setParam`, moves the snapped point;
//   snap off places the raw point; grid off draws no grid line;
// - a polygon or wall outline drawn by clicks finishes on right-click, double-click or a click
//   on its first point with the same op, byte for byte, as Enter;
// - ortho puts an off-axis click on the axis; a typed 500 goes 500 mm toward the cursor;
// - every shortcut, old and new, does what the shortcut table says, on the canvas and in the
//   command line; the canvas opens no context menu;
// - the status row always says how to finish and how to cancel, and lengths are labelled mm.
import assert from "node:assert/strict";
import test from "node:test";

import { create, mockTransport } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { PALETTE, createViewport } from "../../src/apeCAD/scratchpad/static/section/canvas2d.js";
import { DRAFTING_DEFAULTS, orthoPoint, readCommand, toolHint } from "../../src/apeCAD/scratchpad/static/section/drafting.js";
import { normalizeScene } from "../../src/apeCAD/scratchpad/static/section/transport.js";
import { TOOLS_V2 } from "../../src/apeCAD/scratchpad/static/section/tools-v2.js";

const tick = () => new Promise((r) => setTimeout(r, 2));
const VIEW = createViewport({ clientWidth: 800, clientHeight: 600 }); // the editor's view before any fit

// A v2 transport that answers with an empty scene and logs each request.
function scripted() {
  const log = [];
  const scene = normalizeScene({});
  const send = async (req) => {
    log.push(req);
    if (req.action === "draft") return { ok: true, status: 200, scene, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, scene, draft: null };
  };
  send.log = log;
  send.applied = () => log.filter((r) => r.action === "apply").map((r) => r.op);
  return send;
}

// v1 over the mock transport, with the applied ops logged.
function v1Logged() {
  const inner = mockTransport();
  const log = [];
  const send = (req) => { log.push(req); return inner(req); };
  send.log = log;
  send.applied = () => log.filter((r) => r.action === "apply").map((r) => r.op);
  return send;
}

function mount(opts = {}) {
  const listeners = {};
  const container = {
    children: [], focused: 0, appendChild(c) { this.children.push(c); return c; }, addEventListener(t, f) { listeners[t] = f; }, removeEventListener() {},
    focus() { this.focused += 1; }, contains: () => false,
  };
  const transport = opts.transport ?? scripted();
  const ed = create(container, { version: 2, ...opts, transport });
  const root = container.children[0];
  const [, stage, bottom] = root.children;
  const canvas = stage.children[0];
  // Without the status row (the base of the revert checks) each part is a stand-in, so a test
  // fails on its own assertion rather than here.
  const stub = () => ({ children: [], textContent: "", value: "", classList: { contains: () => false }, dispatchEvent() {} });
  const [prompt, cmd, , drafting = stub()] = bottom.children;
  const [hint = stub(), readout = stub(), stepLabel = stub(), gridBtn = stub(), snapBtn = stub(), orthoBtn = stub()] = drafting.children;
  const stepInput = stepLabel.children[0] ?? stub();
  const at = (world) => { const [x, y] = VIEW.worldToScreen(world); return { clientX: x, clientY: y }; };
  const evt = (extra) => { let prevented = false; return { e: { target: null, preventDefault() { prevented = true; }, stopPropagation() {}, ...extra }, prevented: () => prevented }; };
  return {
    ed, root, canvas, prompt, cmd, hint, readout, stepLabel, stepInput, gridBtn, snapBtn, orthoBtn, transport, listeners, container,
    toolbar: root.children[0],
    // A mouse press then click on a button: whether the press kept the browser from focusing it.
    press: async (btn) => {
      const k = evt({ type: "mousedown", button: 0, target: btn });
      btn.dispatchEvent(k.e);
      btn.dispatchEvent({ type: "click", target: btn });
      await tick();
      return k.prevented();
    },
    move: async (world) => { canvas.dispatchEvent({ type: "mousemove", ...at(world) }); await tick(); },
    click: async (world, detail = 1) => {
      canvas.dispatchEvent({ type: "mousemove", ...at(world) });
      canvas.dispatchEvent({ type: "mousedown", button: 0, detail, ...at(world) });
      canvas.dispatchEvent({ type: "mouseup", button: 0, ...at(world) });
      await tick();
    },
    rightClick: async () => { const k = evt({ type: "contextmenu" }); canvas.dispatchEvent(k.e); await tick(); return k.prevented(); },
    key: async (extra) => { const k = evt(extra); listeners.keydown(k.e); await tick(); return k.prevented(); },
    cmdKey: async (extra) => { const k = evt({ type: "keydown", target: cmd, ...extra }); cmd.dispatchEvent(k.e); await tick(); return k.prevented(); },
    type: async (text, key = "Enter") => { cmd.value = text; cmd.dispatchEvent({ type: "keydown", key, target: cmd, preventDefault() {}, stopPropagation() {} }); await tick(); },
  };
}

const json = (op) => JSON.stringify(op);
const near = (a, b) => Math.abs(a - b) < 1e-9;

// --- A. grid and snap -------------------------------------------------------------------------

test("the grid step from setParam and from the status-row control moves the snapped point; snap off places the raw point", async () => {
  const m = mount({ version: 1, transport: v1Logged() });
  await tick();
  m.ed.setTool("bar");
  const p = [113, 87];
  await m.click(p);
  m.ed.setParam("gridStepMm", 25);
  await m.click(p);
  m.stepInput.value = "40";
  m.stepInput.dispatchEvent({ type: "change" });
  await m.click(p);
  const q = [313, 287]; // away from the bars placed so far, so no bar snap takes it
  m.ed.setParam("gridSnap", false);
  await m.click(q);
  await m.key({ key: "F9" }); // snap on again, by its key
  await m.click([513, 487]);
  const bars = m.transport.applied().map((op) => [op.x_mm, op.y_mm]);
  assert.deepEqual(bars.slice(0, 3), [[100, 100], [125, 75], [120, 80]]);
  assert.ok(near(bars[3][0], 313) && near(bars[3][1], 287), `snap off: ${bars[3]}`);
  assert.deepEqual(bars[4], [520, 480]);
  assert.equal(m.stepInput.value, "40");
});

test("grid off draws no grid line; F7 and the Grid button bring it back", async () => {
  const m = mount();
  await tick();
  const log = [];
  const ctx = new Proxy({ strokeStyle: "", stroke() { log.push(ctx.strokeStyle); } }, { get: (t, k) => (k in t ? t[k] : () => {}) });
  m.canvas.getContext = () => ctx;
  const gridStrokes = () => { const n = log.filter((s) => s === PALETTE.gridMinor || s === PALETTE.gridMajor).length; log.length = 0; return n; };
  m.ed.setParam("gridStepMm", 50);
  assert.ok(gridStrokes() > 0, "the grid is drawn by default");
  m.ed.setParam("gridOn", false);
  assert.equal(gridStrokes(), 0, "grid off draws no grid line");
  assert.equal(m.gridBtn.classList.contains("active"), false);
  await m.key({ key: "F7" });
  assert.ok(gridStrokes() > 0, "F7 shows the grid");
  m.gridBtn.dispatchEvent({ type: "click" });
  assert.equal(gridStrokes(), 0, "the Grid button hides it");
});

test("no params: the defaults a host gets are a 50 mm grid, snap on, grid on, ortho off", async () => {
  const m = mount();
  await tick();
  assert.deepEqual(DRAFTING_DEFAULTS, { gridStepMm: 50, gridSnap: true, gridOn: true, ortho: false });
  assert.equal(m.stepInput.value, "50");
  assert.deepEqual([m.gridBtn, m.snapBtn, m.orthoBtn].map((b) => [b.textContent, b.classList.contains("active")]),
    [["Grid F7", true], ["Snap F9", true], ["Ortho F8", false]]);
});

test("a drafting param it cannot use is refused by name, at create and in setParam and the control", async () => {
  assert.throws(() => create({}, { params: { gridOn: 1 } }), /gridOn must be true or false, not 1/);
  assert.throws(() => create({}, { params: { gridStepMm: "50" } }), /gridStepMm must be a grid step in mm from 0\.1 to 10000, not "50"/);
  const m = mount();
  assert.throws(() => m.ed.setParam("gridStepMm", 0), /gridStepMm must be a grid step in mm from 0\.1 to 10000, not 0/);
  assert.throws(() => m.ed.setParam("ortho", "yes"), /ortho must be true or false, not "yes"/);
  m.stepInput.value = "abc";
  m.stepInput.dispatchEvent({ type: "change" });
  assert.equal(m.prompt.textContent, 'Grid step: "abc" is not a grid step in mm from 0.1 to 10000');
  assert.equal(m.stepInput.value, "50", "the step is put back");
});

// Review of PR #92, finding 4: a step too fine or too coarse to draw with is refused by name.
test("the grid step is refused outside 0.1 to 10000 mm, by name, at create, in setParam and in the control", async () => {
  for (const bad of [1e-9, 0.09, 10000.5, 1e9, -5]) {
    assert.throws(() => create({}, { params: { gridStepMm: bad } }), (err) => err.message === `APECADSection: gridStepMm must be a grid step in mm from 0.1 to 10000, not ${bad}`);
  }
  const m = mount();
  for (const ok of [0.1, 2.5, 10000]) m.ed.setParam("gridStepMm", ok);
  assert.throws(() => m.ed.setParam("gridStepMm", 1e-9), /from 0\.1 to 10000, not 1e-9/);
  m.stepInput.value = "0.01";
  m.stepInput.dispatchEvent({ type: "change" });
  assert.equal(m.prompt.textContent, 'Grid step: "0.01" is not a grid step in mm from 0.1 to 10000');
  assert.equal(m.stepInput.value, "10000", "the step is put back");
});

// Review of PR #92, finding 3: F7/F8/F9 and the grid step move the readout, the ghost and the
// typed-distance direction at once, with no mouse move.
test("a param change recomputes the cursor point: readout and typed direction follow F9, F8 and the grid step", async () => {
  const m = mount();
  await tick();
  m.ed.setTool("wall-chain");
  await m.click([0, 0]);
  await m.move([613, 187]);
  assert.equal(m.readout.textContent, "x 600 mm, y 200 mm");
  m.ed.setParam("gridStepMm", 25);
  assert.equal(m.readout.textContent, "x 625 mm, y 175 mm", "grid step");
  await m.key({ key: "F9" });
  assert.match(m.readout.textContent, /^x 613 mm, y 187 mm$/, "snap off");
  await m.key({ key: "F8" });
  assert.equal(m.readout.textContent, "x 613 mm, y 0 mm", "ortho on");
  await m.type("500"); // goes along the ortho direction F8 just set, not the stale diagonal
  await m.type("", "Enter");
  assert.deepEqual(m.transport.applied()[0].point_ids.map((p) => p.xyz.slice(0, 2)), [[0, 0], [500, 0]]);
});

// Review of PR #92, finding 2: a mouse press on a button leaves the focus in the editor, so
// Enter and Space go on drawing; Tab focus is left alone (the button is not made unfocusable).
test("a mouse press on a toolbar button or a status-row toggle keeps the focus in the editor", async () => {
  const m = mount();
  await tick();
  const undo = m.toolbar.children.find((b) => b.textContent === "Undo");
  const polygon = m.toolbar.children.find((b) => b.dataset.tool === "polygon");
  for (const btn of [polygon, undo, m.orthoBtn, m.gridBtn, m.snapBtn]) {
    const before = m.container.focused;
    assert.equal(await m.press(btn), true, `${btn.textContent}: the press does not focus the button`);
    assert.equal(m.container.focused, before + 1, `${btn.textContent}: the editor takes the focus`);
  }
  // Tab: nothing sets tabIndex or disables a button, and a Tab-focused button keeps Enter and
  // Space: the shortcut row "Enter (a focused toolbar button) presses the button, not finish".
  // The reviewer's repro: Polygon by mouse, 4 points, toolbar Undo, then Enter finishes the 3 left.
  await m.press(polygon); // the presses above toggled the three switches back and forth: put them back
  for (const btn of [m.orthoBtn, m.gridBtn, m.snapBtn]) if (btn.classList.contains("active") !== (btn !== m.orthoBtn)) await m.press(btn);
  for (const p of OUTLINE) await m.click(p);
  await m.press(undo);
  await m.key({ key: "Enter" });
  assert.deepEqual(m.transport.applied().map((o) => o.point_ids.length), [3]);
});

// Review of PR #92, finding 5: the wall chain's prompt says a click on its start ends it open.
test("the wall-chain prompt says a click on the start finishes an open chain", async () => {
  const m = mount();
  await tick();
  m.ed.setTool("wall-chain");
  await m.click([0, 0]);
  assert.doesNotMatch(m.prompt.textContent, /open chain/);
  await m.click([1000, 0]);
  assert.match(m.prompt.textContent, /; a click on the start finishes \(open chain\)$/);
});

// --- B. finishing a multi-point shape ---------------------------------------------------------

const OUTLINE = [[0, 0], [1000, 0], [1000, 500], [0, 500]];

async function drawn(tool, finishWith, pts = OUTLINE) {
  const m = mount();
  await tick();
  m.ed.setTool(tool);
  const head = finishWith === "double-click" ? pts.slice(0, -1) : pts;
  for (const p of head) await m.click(p);
  if (finishWith === "Enter") await m.key({ key: "Enter" });
  else if (finishWith === "right-click") await m.rightClick();
  else if (finishWith === "double-click") { await m.click(pts.at(-1), 1); await m.click(pts.at(-1), 2); }
  else if (finishWith === "first point") await m.click([pts[0][0] + 3, pts[0][1] - 4]); // inside the 10 px aperture
  return m.transport.applied();
}

for (const tool of ["polygon", "wall-chain"]) {
  test(`${tool}: right-click, double-click and a click on the first point post Enter's op, byte for byte`, async () => {
    const pts = tool === "polygon" ? OUTLINE : OUTLINE.slice(0, 3);
    const enter = await drawn(tool, "Enter", pts);
    assert.equal(enter.length, 1);
    assert.equal(enter[0].op, tool === "polygon" ? "AddSectionFace" : "AddWallChain");
    assert.deepEqual(enter[0].point_ids.map((p) => p.xyz.slice(0, 2)), pts);
    for (const how of ["right-click", "double-click", "first point"]) {
      const ops = await drawn(tool, how, pts);
      assert.deepEqual(ops.map(json), enter.map(json), `${tool} finished by ${how}`);
    }
  });
}

test("a double-click on the first point closes once and starts no new shape", async () => {
  const m = mount();
  await tick();
  m.ed.setTool("polygon");
  for (const p of OUTLINE) await m.click(p);
  await m.click(OUTLINE[0], 1);
  await m.click(OUTLINE[0], 2);
  assert.equal(m.transport.applied().length, 1);
  await m.key({ key: "Enter" }); // nothing in progress: Enter ends the tool
  assert.equal(m.transport.applied().length, 1);
  assert.match(m.prompt.textContent, /^Select:/);
});

test("Enter on a polygon of 2 points is refused by name and keeps the points", async () => {
  const m = mount();
  await tick();
  m.ed.setTool("polygon");
  await m.click([0, 0]);
  await m.click([1000, 0]);
  await m.key({ key: "Enter" });
  assert.equal(m.prompt.textContent, "Polygon: needs at least 3 points, 2 so far · Esc cancels");
  await m.click([1000, 500]);
  await m.key({ key: "Enter" });
  assert.equal(m.transport.applied().length, 1);
});

test("the canvas opens no context menu, with or without a tool", async () => {
  const m = mount();
  await tick();
  assert.equal(await m.rightClick(), true, "select tool");
  m.ed.setTool("polygon");
  assert.equal(await m.rightClick(), true, "polygon tool");
});

// --- C. ortho and typed distances -------------------------------------------------------------

test("ortho (F8) puts an off-axis click on the horizontal or vertical through the last point", async () => {
  assert.deepEqual(orthoPoint([0, 0], [1000, 150]), [1000, 0]);
  assert.deepEqual(orthoPoint([0, 0], [100, 900]), [0, 900]);
  const m = mount();
  await tick();
  m.ed.setTool("wall-chain");
  await m.click([0, 0]);
  await m.key({ key: "F8" });
  assert.equal(m.orthoBtn.classList.contains("active"), true);
  await m.click([1000, 150]);
  await m.click([1100, 900]);
  await m.key({ key: "Enter" });
  assert.deepEqual(m.transport.applied()[0].point_ids.map((p) => p.xyz.slice(0, 2)), [[0, 0], [1000, 0], [1000, 900]]);
  const off = mount();
  await tick();
  off.ed.setTool("wall-chain");
  await off.click([0, 0]);
  await off.click([1000, 150]);
  await off.key({ key: "Enter" });
  assert.deepEqual(off.transport.applied()[0].point_ids.map((p) => p.xyz.slice(0, 2)), [[0, 0], [1000, 150]], "ortho off: as clicked");
});

test("a typed 500 after a first point, cursor to the right, places (x0 + 500, y0); under ortho too", async () => {
  const m = mount();
  await tick();
  m.ed.setTool("wall-chain");
  await m.click([100, 200]);
  await m.move([900, 200]);
  await m.type("500");
  await m.move([600, 1000]); // up, a little off the vertical: ortho takes the vertical
  m.ed.setParam("ortho", true);
  await m.move([650, 1000]);
  await m.type("300");
  await m.type("", "Enter");
  assert.deepEqual(m.transport.applied()[0].point_ids.map((p) => p.xyz.slice(0, 2)), [[100, 200], [600, 200], [600, 500]]);
});

test("a bare length with no first point or no direction is refused by name, never dropped", async () => {
  const m = mount();
  await tick();
  m.ed.setTool("polygon");
  await m.type("500");
  assert.equal(m.prompt.textContent, "500 mm: place a first point (click, or type x,y in mm) before a distance");
  await m.type("100,100");
  await m.type("250");
  assert.equal(m.prompt.textContent, "250 mm: move the cursor away from the last point to show the direction, then type the distance");
  assert.deepEqual(readCommand("t", { thickness_mm: 250 }), { kind: "ask-thickness", message: "Thickness (mm) <250>: type the wall thickness in mm" });
});

// --- the shortcut table -----------------------------------------------------------------------

// Each row: [shortcut, where, what it does]; `run(m)` drives it and returns what to check.
const SHORTCUTS = [
  ["Ctrl+Z", "canvas", "undoes", async (m) => { await m.key({ key: "z", ctrlKey: true }); return m.transport.log.at(-2)?.action; }, "undo"],
  ["Cmd+Z", "canvas", "undoes", async (m) => { await m.key({ key: "z", metaKey: true }); return m.transport.log.at(-2)?.action; }, "undo"],
  ["Ctrl+Shift+Z", "canvas", "redoes", async (m) => { await m.key({ key: "Z", ctrlKey: true, shiftKey: true }); return m.transport.log.at(-2)?.action; }, "redo"],
  ["Ctrl+Y", "canvas", "redoes", async (m) => { await m.key({ key: "y", ctrlKey: true }); return m.transport.log.at(-2)?.action; }, "redo"],
  ["Ctrl+Z", "command line", "undoes", async (m) => { await m.key({ key: "z", ctrlKey: true, target: m.cmd }); return m.transport.log.at(-2)?.action; }, "undo"],
  ["Esc", "canvas", "drops the shape and the tool", async (m) => { m.ed.setTool("polygon"); await m.click([0, 0]); await m.key({ key: "Escape" }); await m.click([500, 500]); return [m.prompt.textContent.split(":")[0], m.transport.applied().length]; }, ["Select", 0]],
  ["Esc Esc", "canvas", "then clears the selection", async (m) => {
    m.ed.setTool("polygon"); await m.click([0, 0]); await m.key({ key: "Escape" });
    await m.click([400, 300]); const picked = m.root.children[1].children[1].children[0].children[0].textContent;
    await m.key({ key: "Escape" }); return [picked.startsWith("Face"), m.root.children[1].children[1].children[0].children[0].textContent.startsWith("Tool: select")];
  }, [true, true]],
  ["Esc", "command line", "clears the line and cancels", async (m) => { m.ed.setTool("wall-chain"); await m.click([0, 0]); m.cmd.value = "12"; await m.cmdKey({ key: "Escape" }); return [m.cmd.value, m.prompt.textContent.split(":")[0]]; }, ["", "Select"]],
  ["Esc", "grid step field", "cancels", async (m) => { m.ed.setTool("polygon"); await m.key({ key: "Escape", target: m.stepInput }); return m.prompt.textContent.split(":")[0]; }, "Select"],
  ["Enter", "canvas", "finishes the polygon", async (m) => { m.ed.setTool("polygon"); for (const p of OUTLINE) await m.click(p); await m.key({ key: "Enter" }); return m.transport.applied().map((o) => o.op); }, ["AddSectionFace"]],
  ["Space", "canvas", "finishes the polygon", async (m) => { m.ed.setTool("polygon"); for (const p of OUTLINE) await m.click(p); const prevented = await m.key({ key: " " }); return [prevented, m.transport.applied().map((o) => o.op)]; }, [true, ["AddSectionFace"]]],
  ["Right-click", "canvas", "finishes the polygon", async (m) => { m.ed.setTool("polygon"); for (const p of OUTLINE) await m.click(p); await m.rightClick(); return m.transport.applied().map((o) => o.op); }, ["AddSectionFace"]],
  ["Enter", "canvas, nothing drawn", "ends the tool", async (m) => { m.ed.setTool("bar"); await m.key({ key: "Enter" }); return m.prompt.textContent.split(":")[0]; }, "Select"],
  ["Enter", "command line with text", "submits it", async (m) => { m.ed.setTool("bar"); m.cmd.value = "100,200"; await m.cmdKey({ key: "Enter" }); return m.transport.applied().map((o) => [o.op, o.x_mm, o.y_mm]); }, [["AddBar", 100, 200]]],
  ["Space", "command line with text", "submits it, no space typed", async (m) => {
    m.ed.setTool("bar"); m.cmd.value = "100,200"; const prevented = await m.cmdKey({ key: " " });
    return [prevented, m.cmd.value, m.transport.applied().map((o) => [o.op, o.x_mm, o.y_mm])];
  }, [true, "", [["AddBar", 100, 200]]]],
  ["t Space 300 Enter", "command line", "sets the thickness", async (m) => { m.ed.setTool("wall-chain"); m.cmd.value = "t"; await m.cmdKey({ key: " " }); m.cmd.value = "300"; await m.cmdKey({ key: "Enter" }); return m.prompt.textContent; }, "Thickness = 300 mm"],
  ["Enter", "empty command line", "finishes the polygon", async (m) => { m.ed.setTool("polygon"); for (const p of OUTLINE) await m.click(p); await m.cmdKey({ key: "Enter" }); return m.transport.applied().map((o) => o.op); }, ["AddSectionFace"]],
  ["Space", "empty command line", "finishes the polygon", async (m) => { m.ed.setTool("polygon"); for (const p of OUTLINE) await m.click(p); await m.cmdKey({ key: " " }); return m.transport.applied().map((o) => o.op); }, ["AddSectionFace"]],
  ["c Enter", "command line", "closes the polygon", async (m) => { m.ed.setTool("polygon"); for (const p of OUTLINE) await m.click(p); await m.type("c"); return m.transport.applied().map((o) => o.op); }, ["AddSectionFace"]],
  ["Delete", "canvas", "deletes the selection", async (m) => { await m.click([400, 300]); await m.key({ key: "Delete" }); return m.transport.applied().map((o) => o.op); }, ["Delete"]],
  ["Backspace", "canvas", "deletes the selection", async (m) => { await m.click([400, 300]); await m.key({ key: "Backspace" }); return m.transport.applied().map((o) => o.op); }, ["Delete"]],
  ["Delete", "command line", "edits the text only", async (m) => { await m.click([400, 300]); await m.key({ key: "Delete", target: m.cmd }); return m.transport.applied().length; }, 0],
  ["F7", "anywhere", "toggles the grid", async (m) => { const p = await m.key({ key: "F7" }); return [p, m.gridBtn.classList.contains("active")]; }, [true, false]],
  ["F8", "anywhere", "toggles ortho", async (m) => { const p = await m.key({ key: "F8", target: m.cmd }); return [p, m.orthoBtn.classList.contains("active")]; }, [true, true]],
  ["F9", "anywhere", "toggles snap", async (m) => { const p = await m.key({ key: "F9" }); return [p, m.snapBtn.classList.contains("active")]; }, [true, false]],
  ["5 (any printable key)", "canvas", "goes to the command line", async (m) => { const p = await m.key({ key: "5" }); await m.key({ key: "0" }); return [p, m.cmd.value]; }, [true, "50"]],
  // Review of PR #92, finding 1: AltGr (Spanish and Latin-American `@`) is a character, not a shortcut.
  ["AltGr+@ as Ctrl+Alt (Chrome on Windows)", "canvas", "goes to the command line", async (m) => {
    const p = await m.key({ key: "@", ctrlKey: true, altKey: true });
    for (const k of "300,0") await m.key({ key: k });
    return [p, m.cmd.value];
  }, [true, "@300,0"]],
  ["AltGr+@ as AltGraph", "canvas", "goes to the command line", async (m) => {
    const p = await m.key({ key: "@", altKey: true, getModifierState: (s) => s === "AltGraph" });
    for (const k of "300,0") await m.key({ key: k });
    return [p, m.cmd.value];
  }, [true, "@300,0"]],
  ["AltGr+@ 300,0 Enter", "canvas", "places a point relative to the last one", async (m) => {
    m.ed.setTool("wall-chain"); await m.click([100, 100]);
    await m.key({ key: "@", ctrlKey: true, altKey: true });
    for (const k of "300,0") await m.key({ key: k });
    await m.cmdKey({ key: "Enter" }); await m.cmdKey({ key: "Enter" });
    return m.transport.applied().map((o) => o.point_ids.map((q) => q.xyz.slice(0, 2)));
  }, [[[100, 100], [400, 100]]]],
  ["Alt+key (not AltGr)", "canvas", "is left to the browser", async (m) => { const p = await m.key({ key: "f", altKey: true }); return [p, m.cmd.value]; }, [false, ""]],
  ["Enter", "a focused toolbar button", "presses the button, not finish", async (m) => { m.ed.setTool("polygon"); await m.click([0, 0]); const p = await m.key({ key: "Enter", target: { tagName: "BUTTON" } }); return [p, m.prompt.textContent.split(":")[0]]; }, [false, "Polygon"]],
];

// A scene with one 1000 x 600 face, so Select and Delete have something to pick.
function withFace() {
  const send = scripted();
  const face = { entity_id: 7, label: null, role: "concrete", material: "C30", boundary: { kind: "ring", ring_mm: [[0, 0], [1000, 0], [1000, 600], [0, 600]] }, holes: [] };
  const scene = normalizeScene({ section_faces: [face] });
  const inner = send;
  const out = async (req) => { const res = await inner(req); return { ...res, scene }; };
  out.log = send.log;
  out.applied = send.applied;
  return out;
}

for (const [keys, where, does, run, expected] of SHORTCUTS) {
  test(`shortcut: ${keys} (${where}) ${does}`, async () => {
    const m = mount({ transport: withFace() });
    await tick();
    await m.ed.applyOp({ op: "AddBar", x_mm: 5000, y_mm: 5000, designation: "Ø16" }); // something to undo
    if (/redo/.test(does)) await m.ed.undo();
    m.transport.log.length = 0;
    if (/undo|redo/.test(does)) m.transport.log.push({ action: "-" });
    assert.deepEqual(await run(m), expected);
  });
}

// --- prompts, hints and units ---------------------------------------------------------------

test("for every tool the status row says how to finish and how to cancel", async () => {
  const m = mount();
  await tick();
  for (const [tool] of TOOLS_V2) {
    m.ed.setTool(tool);
    assert.match(m.hint.textContent, /Esc (cancels|clears)/, `${tool}: ${m.hint.textContent}`);
    assert.match(m.hint.textContent, tool === "select" ? /Delete removes the selection/ : /Enter, Space or right-click (ends|finishes)/, `${tool}: ${m.hint.textContent}`);
  }
  m.ed.setTool("polygon");
  await m.click([0, 0]);
  assert.equal(m.hint.textContent, "Polygon: Enter, Space, right-click or double-click finishes · Esc cancels");
  assert.equal(toolHint("hoop", 2), "Hoop: Enter, Space, right-click or double-click finishes · Esc cancels");
});

test("the readout, the grid control and the prompts name mm", async () => {
  const m = mount();
  await tick();
  assert.equal(m.readout.textContent, "x – mm, y – mm");
  await m.move([1250, 300]);
  assert.equal(m.readout.textContent, "x 1250 mm, y 300 mm");
  assert.equal(m.stepLabel.textContent, "Grid step (mm)");
  m.ed.setTool("wall-chain");
  assert.equal(m.prompt.textContent, "Wall chain: click the first axis point, or type x,y (mm); t 250 (mm) sets the thickness");
  await m.click([0, 0]);
  assert.match(m.prompt.textContent, /type a distance \(mm\)/);
  assert.match(m.cmd.placeholder, /x,y \(mm\).*t 250 \(mm\)/);
});
