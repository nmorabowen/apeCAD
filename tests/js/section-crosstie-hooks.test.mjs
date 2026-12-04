// Crosstie hooks (ACI 318-25 §25.3, §25.7.1): the drawn centreline. Run: node --test tests/js
import assert from "node:assert/strict";
import { test } from "node:test";

import { crosstiePath, defaultBendDiameter, hookDetail } from "../../src/apeCAD/scratchpad/static/section/crosstie-hooks.js";
import { displayList } from "../../src/apeCAD/scratchpad/static/section/display2d.js";

const tie = (extra = {}) => ({ diameter_mm: 10, hooks: "135-135", ...extra });
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test("the code defaults: Table 25.3.2 bend, 135° tail max(6db, 75 mm), 90° tail 6db, 90° at B", () => {
  close(defaultBendDiameter(10), 40);
  close(defaultBendDiameter(16), 64);
  close(defaultBendDiameter(20), 120);
  assert.deepEqual(hookDetail(tie()), { angleA: 135, angleB: 135, extA: 75, extB: 75, bend: 40, end90: null });
  assert.deepEqual(hookDetail(tie({ diameter_mm: 16, hooks: "135-90" })), { angleA: 135, angleB: 90, extA: 96, extB: 96, bend: 64, end90: "B" });
  assert.deepEqual(hookDetail(tie({ hooks: "135-90", hook_90_end: "A" })), { angleA: 90, angleB: 135, extA: 60, extB: 75, bend: 40, end90: "A" });
  // Fields set on the crosstie win over the code's.
  assert.deepEqual(hookDetail(tie({ bend_diameter_mm: 50, extension_135_mm: 90 })), { angleA: 135, angleB: 135, extA: 90, extB: 90, bend: 50, end90: null });
});

test("the run is tangent to both bends, the bends wrap the far side, the tails have their length", () => {
  const a = [0, 0], b = [400, 0], rBar = 10; // Ø20 bars; Ø10 tie: bend 40 inside, so ri = 20
  const path = crosstiePath(a, b, rBar, rBar, tie({ hooks: "135-90" }), 12);
  // tail A, 13 arc points of A, 13 of B, tail B
  assert.equal(path.length, 28);
  const ri = 20, rc = ri + 5; // centreline radius about the bend centre
  const oA = [ri - rBar, 0], oB = [400 - (ri - rBar), 0];
  for (const p of path.slice(1, 14)) close(dist(p, oA), rc, 1e-9);
  for (const p of path.slice(14, 27)) close(dist(p, oB), rc, 1e-9);
  // The run: from A's tangent point to B's, on one side, parallel to the bars' line.
  close(path[13][1], rc);
  close(path[14][1], rc);
  // The bend reaches the far side of each bar: beyond A (x < 0) and beyond B (x > 400).
  assert.ok(Math.min(...path.map((p) => p[0])) < -rBar);
  assert.ok(Math.max(...path.slice(14, 27).map((p) => p[0])) > 400 + rBar);
  // Tails: 135° at A, 75 mm, turned inward (towards B); 90° at B, 60 mm, square to the tie.
  close(dist(path[0], path[1]), 75);
  close(dist(path[27], path[26]), 60);
  const tA = [(path[0][0] - path[1][0]) / 75, (path[0][1] - path[1][1]) / 75];
  close(tA[0], Math.SQRT1_2, 1e-9); // inward: +x, towards B
  close(tA[1], -Math.SQRT1_2, 1e-9); // across, to the core side away from the run
  const tB = [(path[27][0] - path[26][0]) / 60, (path[27][1] - path[26][1]) / 60];
  close(tB[0], 0, 1e-9);
  close(tB[1], -1, 1e-9);
  // No tail crosses its bar: every tail point stays outside the bar's disc.
  for (const [p, c] of [[path[0], a], [path[27], b]]) assert.ok(dist(p, c) > rBar);
});

test("the display list draws a crosstie as its hooked path, picks it by its segment", () => {
  const scene = {
    bars: [{ entity_id: 1, centre_mm: [0, 0], diameter_mm: 20 }, { entity_id: 2, centre_mm: [300, 0], diameter_mm: 20 }],
    crossties: [{ entity_id: 3, bar_a_id: 1, bar_b_id: 2, start_mm: [0, 0], end_mm: [300, 0], diameter_mm: 10, hooks: "135-135" }],
  };
  const entry = displayList(scene).entries.find((e) => e.kind === "Crosstie");
  assert.deepEqual(entry.segment, [[0, 0], [300, 0]]);
  assert.ok(Array.isArray(entry.path) && entry.path.length > 4);
  assert.deepEqual(entry.path, crosstiePath([0, 0], [300, 0], 10, 10, scene.crossties[0]));
});
