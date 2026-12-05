// A crosstie's hooks as ACI 318-25 details them (§25.3.2, §25.3.4, §25.7.1.6), as a drawn
// centreline: the straight run tangent to the two bars it engages, at each end a bend round the
// far side of the bar (135° or 90°), then the straight tail. The 135° tail turns inward, into the
// core; no tail crosses its bar. Pure: no DOM, no canvas (ADR 0023). The fields and their
// defaults are `apeCAD/ops/section_ties.py`'s: a None field is the code default.

export const MIN_EXTENSION_135_MM = 75;

/** The hook fields of a new crosstie from the client's params: `crosstie_hooks` ("135-135" or
 * "135-90") and, for "135-90", `crosstie_hook_90_end` ("A", the first bar picked, or "B"; other
 * values leave the op's default, B). Additive: params without them give API 4's op. */
export function newCrosstieHooks(params) {
  const hooks = String(params.crosstie_hooks || "135-135");
  const end = params.crosstie_hook_90_end;
  return hooks === "135-90" && (end === "A" || end === "B") ? { hooks, hook_90_end: end } : { hooks };
}
export const SMALL_TIE_MAX_DB_MM = 16; // Table 25.3.2: 4 db up to Ø16, 6 db above

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Table 25.3.2's inside bend diameter of a tie of diameter `db`. */
export function defaultBendDiameter(db) {
  return (db <= SMALL_TIE_MAX_DB_MM + 1e-9 ? 4 : 6) * db;
}

/** `{angleA, angleB, extA, extB, bend, end90}` of a scene crosstie: its `hooks` ("135-135" or
 * "135-90"), `diameter_mm`, and the optional `hook_90_end`, `bend_diameter_mm`,
 * `extension_135_mm`, `extension_90_mm`. `end90` is null for "135-135". */
export function hookDetail(tie) {
  const db = num(Number(tie.diameter_mm)) ?? 10;
  const end90 = tie.hooks === "135-90" ? (tie.hook_90_end === "A" ? "A" : "B") : null;
  const ext135 = num(tie.extension_135_mm) ?? Math.max(6 * db, MIN_EXTENSION_135_MM);
  const ext90 = num(tie.extension_90_mm) ?? 6 * db;
  return {
    angleA: end90 === "A" ? 90 : 135,
    angleB: end90 === "B" ? 90 : 135,
    extA: end90 === "A" ? ext90 : ext135,
    extB: end90 === "B" ? ext90 : ext135,
    bend: num(tie.bend_diameter_mm) ?? defaultBendDiameter(db),
    end90,
  };
}

// One end: the bend about a centre `c + (ri - rBar) u` (the bar sits in the bend against its
// far side), of centreline radius `ri + db/2`, `ri = max(bend/2, rBar)`. `u` points from this
// end to the other; `n` is the side the run is on. φ = 0 is the run's tangent point; φ grows
// round the far side of the bar.
function end(c, rBar, u, n, db, bend, angleDeg, ext, steps) {
  const ri = Math.max(bend / 2, rBar);
  const k = ri - rBar, rc = ri + db / 2;
  const o = [c[0] + k * u[0], c[1] + k * u[1]];
  const at = (phi) => [o[0] + rc * (Math.cos(phi) * n[0] - Math.sin(phi) * u[0]), o[1] + rc * (Math.cos(phi) * n[1] - Math.sin(phi) * u[1])];
  const theta = (angleDeg * Math.PI) / 180;
  const arc = [];
  for (let i = 0; i <= steps; i++) arc.push(at((theta * i) / steps));
  const tangent = [-Math.sin(theta) * n[0] - Math.cos(theta) * u[0], -Math.sin(theta) * n[1] - Math.cos(theta) * u[1]];
  const last = arc[arc.length - 1];
  return { arc, tail: [last[0] + ext * tangent[0], last[1] + ext * tangent[1]] };
}

/** The crosstie's drawn centreline, mm: tail A, bend A, run, bend B, tail B; null when the two
 * bars coincide. `a`, `b` are the bar centres; `rA`, `rB` their radii; `tie` the scene item. */
export function crosstiePath(a, b, rA, rB, tie, steps = 12) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (!(len > 1e-9)) return null;
  const u = [dx / len, dy / len], n = [-u[1], u[0]];
  const db = num(Number(tie.diameter_mm)) ?? 10;
  const h = hookDetail(tie);
  const endA = end(a, rA, u, n, db, h.bend, h.angleA, h.extA, steps);
  const endB = end(b, rB, [-u[0], -u[1]], n, db, h.bend, h.angleB, h.extB, steps);
  return [endA.tail, ...endA.arc.slice().reverse(), ...endB.arc, endB.tail];
}
