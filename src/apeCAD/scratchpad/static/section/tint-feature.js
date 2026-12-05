// Client API 5 feature "tint" (ADR 0043 Errata 8, Proposed (prototype)): a host colours the
// drawing by material NAME. apeCAD knows names only, never materials: the host groups the
// drawn names (by what they are bound to) and gives each group a swatch, one of the eight canvas
// roles `--apecad-tint0..7` (`canvas2d.js`, paper and dark, ADR 0038 gates). A face (concrete or
// steel; a void takes no material) and a bar take their group's swatch; ties, guides and
// annotations are not tinted. A results overlay suspends the tint while it is shown. The tint is
// view state: it makes no revision, never dirties a document and emits nothing.
//
//   setTint({groups: [{names: [string], unnamed?: bool, swatch: 0..7}]} | null) -> {counts, unmatched}
//   getTint() -> {groups, counts, unmatched} | null
//
// `unnamed: true` takes the bars that name no steel (the section's default). `counts[i]` is how
// many drawn objects group i takes; `unmatched` how many faces and bars no group takes. A name in
// two groups, a swatch outside 0..7 and any other key are refused by name. No DOM access.

import { shapesOf } from "./selection.js";

export const TINT_SWATCHES = 8;

const show = (value) => {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};

const fail = (what) => { throw new Error(`APECADSection.setTint: ${what}`); };

// The checked spec, or null to clear.
export function checkTint(spec) {
  if (spec === null || spec === undefined) return null;
  if (typeof spec !== "object" || Array.isArray(spec)) fail(`expected {groups: [...]} or null, not ${show(spec)}`);
  for (const key of Object.keys(spec)) if (key !== "groups") fail(`unknown key "${key}", expected groups`);
  if (!Array.isArray(spec.groups)) fail(`groups must be a list, not ${show(spec.groups)}`);
  const seen = new Map();
  let unnamedAt = -1;
  const groups = spec.groups.map((g, i) => {
    if (!g || typeof g !== "object" || Array.isArray(g)) fail(`groups[${i}] must be an object of names, unnamed and swatch`);
    for (const key of Object.keys(g)) if (!["names", "unnamed", "swatch"].includes(key)) fail(`groups[${i}] has unknown key "${key}", expected names, unnamed or swatch`);
    const names = g.names ?? [];
    if (!Array.isArray(names) || names.some((n) => typeof n !== "string" || n.trim() === "")) fail(`groups[${i}].names must be a list of non-blank names`);
    for (const n of names) {
      if (seen.has(n)) fail(`the name "${n}" is in groups[${seen.get(n)}] and groups[${i}]`);
      seen.set(n, i);
    }
    const unnamed = g.unnamed ?? false;
    if (typeof unnamed !== "boolean") fail(`groups[${i}].unnamed must be true or false`);
    if (unnamed && unnamedAt >= 0) fail(`groups[${unnamedAt}] and groups[${i}] both take the unnamed bars`);
    if (unnamed) unnamedAt = i;
    const swatch = g.swatch;
    if (!Number.isInteger(swatch) || swatch < 0 || swatch >= TINT_SWATCHES) fail(`groups[${i}].swatch must be a whole number 0 to ${TINT_SWATCHES - 1}, not ${show(swatch)}`);
    return Object.freeze({ names: Object.freeze([...names]), unnamed, swatch });
  });
  return Object.freeze({ groups: Object.freeze(groups) });
}

// Every tintable drawn object: `{shape, name}` (name null for a bar that names no steel).
export function tintables(scene) {
  const byId = new Map();
  for (const key of ["concrete_faces", "section_faces", "bars"]) {
    for (const item of Array.isArray(scene?.[key]) ? scene[key] : []) byId.set(`${key === "bars" ? "bar" : "face"}:${Number(item.entity_id ?? item.id)}`, item);
  }
  const out = [];
  for (const shape of shapesOf(scene)) {
    const { kind, id } = shape.ref;
    if (kind !== "bar" && kind !== "face") continue;
    if (shape.layer === "void") continue;
    const item = byId.get(`${kind}:${id}`);
    const name = typeof item?.material === "string" && item.material.trim() !== "" ? item.material : null;
    if (kind === "face" && name === null) continue;
    out.push({ shape, name });
  }
  return out;
}

// Which group each tintable takes (-1 for none), and the counts.
export function tintMatch(spec, scene) {
  const items = tintables(scene);
  if (!spec) return { items, at: items.map(() => -1), counts: [], unmatched: items.length };
  const byName = new Map();
  let unnamedAt = -1;
  spec.groups.forEach((g, i) => { for (const n of g.names) byName.set(n, i); if (g.unnamed) unnamedAt = i; });
  const counts = spec.groups.map(() => 0);
  let unmatched = 0;
  const at = items.map((it) => {
    const i = it.name === null ? (it.shape.ref.kind === "bar" ? unnamedAt : -1) : (byName.get(it.name) ?? -1);
    if (i >= 0) counts[i] += 1;
    else unmatched += 1;
    return i;
  });
  return { items, at, counts, unmatched };
}

export function createTint({ scene, suspended }) {
  let spec = null;
  const answer = () => {
    const m = tintMatch(spec, scene());
    return { counts: m.counts, unmatched: m.unmatched };
  };
  return {
    set(value) { spec = checkTint(value); return answer(); },
    get: () => (spec ? { groups: spec.groups.map((g) => ({ names: [...g.names], unnamed: g.unnamed, swatch: g.swatch })), ...answer() } : null),
    active: () => spec !== null && !suspended(),
    groups: () => spec?.groups ?? [],
    match: () => tintMatch(spec, scene()),
  };
}
