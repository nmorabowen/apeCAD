// The `create` options a host that owns its own frame passes (client API 5, feature "engine";
// ADR 0043, Proposed (prototype)): `keys`, `lengthUnit`, `drafting` and `confirm`, each read and
// refused by name here. Every option is additive: absent, the client is API 4's, byte for byte.
// Lengths are stored in mm everywhere; `lengthUnit` only changes what a person reads and types.
// No DOM, no module-scope state.

import { checkDraftingParam, DRAFTING_DEFAULTS } from "./drafting.js";
import { LENGTH_UNITS, lengthText } from "./input-parse.js";
import { AID_KEYS } from "./osnap-session.js";

export { LENGTH_UNITS, lengthText };

// The API 5 features this client has, frozen in the order they land; with the last one
// (`annotations`, ADR 0043 Errata 3) `API_VERSION` is 5. A host checks for the feature it calls.
// "selection", "grips", "modify" (Errata 2) and the annotation commands are on with `create`'s
// `selection: true`; the Construction layer is drawn whenever the document holds annotations.
// "pickfilter" and "query" (Errata 7) are on with `selection: true` too, as is "tint" (Errata 8).
export const API_FEATURES = Object.freeze(["engine", "theme", "osnap", "selection", "grips", "modify", "annotations", "pickfilter", "query", "tint"]);

const show = (value) => {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};

export function keysOption(value) {
  if (value === undefined || value === null || value === "client") return "client";
  if (value === "host") return "host";
  throw new Error(`APECADSection.create: keys ${show(value)} is not supported, expected "client" or "host"`);
}

// `lengthUnit` (create) and `setLengthUnit(unit)` (API 5, additive): mm, cm, m, in or ft.
export function lengthUnitOption(value, where = "create: lengthUnit") {
  if (value === undefined || value === null) return "mm";
  if (typeof value === "string" && Object.hasOwn(LENGTH_UNITS, value)) return value;
  throw new Error(`APECADSection.${where} ${show(value)} is not supported, expected mm, cm, m, in or ft`);
}

// `drafting` (create) and `setDrafting` (a patch): the drafting params by name; each value is
// checked as `setParam` checks it, and any other key is refused by name. Feature "osnap"'s keys
// (`osnap`, `polar`, `otrack`) pass here and are read by `osnap-session.js::aidsPatch`.
export const DRAFTING_KEYS = Object.freeze(Object.keys(DRAFTING_DEFAULTS));
export function draftingPatch(value, where = "drafting") {
  if (value === undefined || value === null) return {};
  const known = [...DRAFTING_KEYS, ...AID_KEYS].join(", ");
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`APECADSection: ${where} ${show(value)} is not an object of ${known}`);
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (AID_KEYS.includes(key)) continue;
    if (!DRAFTING_KEYS.includes(key)) throw new Error(`APECADSection: unknown ${where} key "${key}", expected ${known}`);
    checkDraftingParam(key, v);
    out[key] = v;
  }
  return out;
}

// `confirm({code, title, message, danger})` resolves true to go on. Absent: the client asks
// nothing and acts as API 4 does.
export function confirmOption(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "function") throw new Error(`APECADSection.create: confirm must be a function returning a promise of a boolean, not ${show(value)}`);
  return value;
}
