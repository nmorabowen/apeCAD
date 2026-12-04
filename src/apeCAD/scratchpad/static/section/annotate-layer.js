// The Construction layer's show and hide (client API 5 feature "annotations"; ADR 0043
// Errata 3, Proposed (prototype)): view state, never in the document. Hidden, its construction
// lines and dimensions are not drawn, picked or snapped to: every consumer reads `shown()`, the
// scene without them (memoised per scene, so the snap cache holds). `getLayers()` and
// `setLayers({construction})` are the API; anything else is refused by name. No DOM access.

import { paintAnnotations } from "./annotate-paint.js";
import { withoutAnnotations } from "./annotate.js";

export function createLayers(getScene) {
  const layers = { construction: true };
  let memo = { scene: null, shown: null };
  const shown = () => {
    const scene = getScene();
    if (layers.construction) return scene;
    if (memo.scene !== scene) memo = { scene, shown: withoutAnnotations(scene) };
    return memo.shown;
  };
  function set(patch) {
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) throw new Error("APECADSection.setLayers: expected an object such as {construction: false}");
    for (const [key, value] of Object.entries(patch)) {
      if (key !== "construction") throw new Error(`APECADSection.setLayers: unknown layer "${key}", expected construction`);
      if (typeof value !== "boolean") throw new Error(`APECADSection.setLayers: construction must be true or false, not ${JSON.stringify(value)}`);
    }
    Object.assign(layers, patch);
    return { ...layers };
  }
  return {
    shown, set, get: () => ({ ...layers }),
    paint: (ctx, view, { palette, unit, preview }) => paintAnnotations(ctx, view, { scene: shown(), preview, palette, unit }),
  };
}
