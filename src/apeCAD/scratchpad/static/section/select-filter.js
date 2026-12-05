// The pick filter (client API 5 feature "pickfilter"; ADR 0043 Errata 7, Proposed (prototype)):
// which classes of drawn object a click, the hover, Shift+Space, a double-click, a window, a
// crossing, Ctrl+A, `selectBy({all | similar | invert})` and a modify command's picks may take.
// A host names classes, never layers: apeCAD maps each class to the layers it draws, so a layer
// renamed here never reaches a host. The filter is view state: it changes no selection, no
// document, no snap candidate, and emits nothing. `null` is All (API 5 as it was).
// Pure: no DOM, no module-scope state.

import { itemOf } from "./selection.js";

// class -> the drawing layers it takes (the layers `selection.js::shapesOf` gives).
export const PICK_CLASSES = Object.freeze({
  bar: Object.freeze(["bar"]),
  hoop: Object.freeze(["hoop"]),
  crosstie: Object.freeze(["crosstie"]),
  circular: Object.freeze(["circular-tie"]),
  face: Object.freeze(["concrete", "steel"]),
  opening: Object.freeze(["void"]),
  leg: Object.freeze(["leg"]),
  cover: Object.freeze(["cover"]),
  xline: Object.freeze(["xline"]),
  dimension: Object.freeze(["dimension"]),
});
export const PICK_CLASS_NAMES = Object.freeze(Object.keys(PICK_CLASSES));

const show = (v) => {
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
};

// `setPickFilter(classes | null)`: null (or every class) is All; else the classes, in
// PICK_CLASS_NAMES order, without duplicates. An unknown class is refused by name.
export function checkPickFilter(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) throw new Error(`APECADSection.setPickFilter: expected a list of classes or null, not ${show(value)}`);
  for (const c of value) {
    if (typeof c !== "string" || !Object.hasOwn(PICK_CLASSES, c)) {
      throw new Error(`APECADSection.setPickFilter: unknown class ${show(c)}, expected one of ${PICK_CLASS_NAMES.join(", ")}`);
    }
  }
  const out = PICK_CLASS_NAMES.filter((c) => value.includes(c));
  return out.length === PICK_CLASS_NAMES.length ? null : Object.freeze(out);
}

// `getPickFilter()` and `setPickFilter`'s answer.
export const filterState = (classes) => ({ classes: [...(classes ?? PICK_CLASS_NAMES)], all: classes === null });

// The layers a filter lets through, or null for All.
export const layersOf = (classes) => (classes === null ? null : new Set(classes.flatMap((c) => PICK_CLASSES[c])));

// Does a shape (`{ref, layer}`) pass?
export const shapePasses = (layers, shape) => layers === null || layers.has(shape.layer);

const KIND_LAYER = { bar: "bar", hoop: "hoop", crosstie: "crosstie", circular: "circular-tie", leg: "leg", cover: "cover", xline: "xline", dimension: "dimension" };

// The layer a ref is drawn on (a face's by its role), or null (a template).
export function refLayer(scene, ref) {
  if (ref.kind !== "face") return KIND_LAYER[ref.kind] ?? null;
  const role = String(itemOf(scene, ref)?.role ?? "concrete");
  return role === "steel" || role === "void" ? role : "concrete";
}

// Does a ref pass? A template (it stands for parts of every class) passes only All.
export function refPasses(scene, layers, ref) {
  if (layers === null) return true;
  const layer = refLayer(scene, ref);
  return layer !== null && layers.has(layer);
}
