// API 5 `setLengthUnit` (additive; apeSection's display units change without recreating the
// client) and the `ft` length unit. The oracles are the requests a recording transport receives
// and the `prompt` events; never the client's DOM.
import assert from "node:assert/strict";
import test from "node:test";

import { create, EVENTS, LENGTH_UNITS } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { lengthText, parseLengthMm } from "../../src/apeCAD/scratchpad/static/section/input-parse.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };

function host() {
  const requests = [];
  const send = async (req) => {
    if (req.action === "apply") requests.push(req);
    if (req.action === "draft") return { ok: true, status: 200, revision: 1, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, revision: 1 + requests.length, scene: { bars: [] }, created_ids: [] };
  };
  send.transportVersion = 2;
  send.requests = requests;
  return send;
}

async function mount(opts = {}) {
  const container = { children: [], tabIndex: -1, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, removeEventListener() {} };
  const transport = host();
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true, confirm: async () => true, drafting: { osnap: { on: false }, gridSnap: false }, ...opts });
  const heard = [];
  for (const type of EVENTS) ed.on(type, (p) => heard.push([type, p]));
  await tick();
  return { ed, transport, prompts: () => heard.filter(([t]) => t === "prompt").map(([, p]) => p) };
}

test("ft is a length unit: 304.8 mm, typed and shown", () => {
  assert.equal(LENGTH_UNITS.ft, 304.8);
  assert.equal(parseLengthMm("2 ft"), 609.6);
  assert.ok(Math.abs(parseLengthMm("1.5", "ft") - 457.2) < 1e-9);
  assert.equal(lengthText(609.6, "ft"), "2");
});

test("setLengthUnit: the prompts speak the new unit and typed input is read in it; the ops stay mm", async () => {
  const m = await mount({ lengthUnit: "mm" });
  assert.equal(m.ed.getLengthUnit(), "mm");
  assert.equal(m.ed.setLengthUnit("in"), "in");
  m.ed.command("rect");
  assert.match(m.prompts().at(-1).step, /\(in\)/);
  await m.ed.input("0,0");
  await m.ed.input("10,10");
  assert.equal(m.ed.setLengthUnit("ft"), "ft");
  m.ed.command("rect");
  await m.ed.input("0,0");
  await m.ed.input("1,1");
  const pts = m.transport.requests.map((r) => JSON.stringify(r.ops ?? r.op));
  assert.equal(pts.length, 2, pts.join("\n"));
  assert.match(pts[0], /254/);
  assert.match(pts[1], /304\.8/);
});

test("setLengthUnit refuses a unit it does not have, by name, and keeps the one in force", async () => {
  const m = await mount({ lengthUnit: "m" });
  assert.throws(() => m.ed.setLengthUnit("yd"), /setLengthUnit: "yd" is not supported, expected mm, cm, m, in or ft/);
  assert.equal(m.ed.getLengthUnit(), "m");
});
