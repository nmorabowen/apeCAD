// Which end of a new crosstie carries the 90° hook (client params `crosstie_hooks` and
// `crosstie_hook_90_end`, additive; AddCrosstie's `hook_90_end`, ADR 0024 Errata). The oracle is
// the request a recording transport receives; never the client's DOM.
import assert from "node:assert/strict";
import test from "node:test";

import { create } from "../../src/apeCAD/scratchpad/static/section/apecad-section.js";
import { newCrosstieHooks } from "../../src/apeCAD/scratchpad/static/section/crosstie-hooks.js";

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));
const HOST_CHROME = { toolbar: false, sidebar: false, prompt: false, commandLine: false, statusRow: false };
const BARS = [
  { entity_id: 4, point_id: null, centre_mm: [-100, 0], diameter_mm: 16, designation: "Ø16" },
  { entity_id: 5, point_id: null, centre_mm: [100, 0], diameter_mm: 16, designation: "Ø16" },
];

async function mount() {
  const container = { children: [], tabIndex: -1, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, removeEventListener() {} };
  const requests = [];
  const transport = async (req) => {
    if (req.action === "apply") requests.push(req);
    if (req.action === "draft") return { ok: true, status: 200, revision: 1, draft: { schema: "apeCAD.section-draft", version: 2 } };
    return { ok: true, status: 200, revision: 1 + requests.length, scene: { bars: JSON.parse(JSON.stringify(BARS)) }, created_ids: [] };
  };
  transport.transportVersion = 2;
  const ed = create(container, { version: 2, transport, chrome: HOST_CHROME, keys: "host", selection: true, confirm: async () => true, drafting: { osnap: { on: true }, gridSnap: false } });
  await tick();
  await ed.sync();
  ed.setView({ scale: 1, panX: 400, panY: 300 });
  return { ed, ops: () => requests.flatMap((r) => r.ops ?? [r.op]) };
}

test("newCrosstieHooks: the 90° end only with 135-90 and A or B", () => {
  assert.deepEqual(newCrosstieHooks({}), { hooks: "135-135" });
  assert.deepEqual(newCrosstieHooks({ crosstie_hooks: "135-90" }), { hooks: "135-90" });
  assert.deepEqual(newCrosstieHooks({ crosstie_hooks: "135-90", crosstie_hook_90_end: "A" }), { hooks: "135-90", hook_90_end: "A" });
  assert.deepEqual(newCrosstieHooks({ crosstie_hooks: "135-135", crosstie_hook_90_end: "A" }), { hooks: "135-135" });
  assert.deepEqual(newCrosstieHooks({ crosstie_hooks: "135-90", crosstie_hook_90_end: "C" }), { hooks: "135-90" });
});

test("CT by points sends the 90° end the params name; without it the op is as before", async () => {
  const m = await mount();
  m.ed.setParam("crosstie_hooks", "135-90");
  m.ed.setParam("crosstie_hook_90_end", "A");
  m.ed.command("crosstie");
  await m.ed.input({ point: [-100, 0] });
  await m.ed.input({ point: [100, 0] });
  const tie = m.ops().find((o) => o.op === "AddCrosstie");
  assert.ok(tie, JSON.stringify(m.ops()));
  assert.deepEqual([tie.hooks, tie.hook_90_end], ["135-90", "A"]);
});
