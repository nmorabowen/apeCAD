// The command surface of client API 5 (feature "engine"; ADR 0043, Proposed (prototype)): the
// command list a host offers, the structured prompt it shows, and the view it reads. A host
// drives the client with `command(name)`, `input(...)`, `finish()` and `cancel()` and listens to
// `prompt`, `command`, `cursor`, `view`, `drafting`, `message`, `transaction` and `contextmenu`;
// it never reads the client's DOM or regexes its text. No DOM, no module-scope state.

import { isMultiPoint, minPoints, takesOrtho, toolName, toolPrompt } from "./drafting.js";
import { ANNOTATE_OPTIONS, ANNOTATE_TOOLS } from "./annotate-session.js";
import { MODIFY_TOOLS } from "./modify.js";
import { TOOLS_V2 } from "./tools-v2.js";

export const TOOLS_V1 = Object.freeze([
  ["select", "Select"], ["rect", "Rectangle"], ["polygon", "Polygon"], ["opening", "Opening"],
  ["wall-chain", "Wall chain"], ["wall-leg", "Wall leg"], ["cover", "Cover"],
  ["bar", "Bar"], ["bar-row", "Bar row"], ["bars-edge", "Edge bars"],
  ["hoop", "Hoop"], ["crosstie", "Crosstie"], ["delete", "Delete"],
].map((t) => Object.freeze(t)));

// The typed options a tool takes, `key` what `input` reads and `label` what a person reads.
const CLOSE = Object.freeze({ key: "c", label: "Close" });
const UNDO = Object.freeze({ key: "u", label: "Undo" });
const THICKNESS = Object.freeze({ key: "t", label: "Thickness" });
const OPTIONS = {
  polygon: [CLOSE, UNDO], opening: [CLOSE, UNDO], hole: [CLOSE, UNDO],
  "wall-chain": [THICKNESS, UNDO], "wall-leg": [THICKNESS, UNDO],
  rect: [UNDO], circle: [UNDO], "bar-row": [UNDO], hoop: [UNDO], crosstie: [UNDO],
};
// Feature "modify" (ADR 0043 Errata 2): a hoop by points closes with `c` as a polygon does.
const MODIFY_OPTIONS = { hoop: [CLOSE, UNDO] };
export const toolOptions = (tool, modify = false) => (modify && (MODIFY_OPTIONS[tool] || ANNOTATE_OPTIONS[tool])) || OPTIONS[tool] || [];

// What a person picks: bars for a hoop or crosstie, objects for cover, delete and edge bars.
const PICKS = new Set(["hoop", "crosstie", "cover", "delete", "bars-edge", "select"]);

// `commands()`: every tool but Select (`cancel()` is Select), in toolbar order; with feature
// "modify", the modify commands after them, then the Construction layer's (feature "annotations").
export function commandList(version, modify = false) {
  return [...(version === 2 ? TOOLS_V2 : TOOLS_V1), ...(modify ? [...MODIFY_TOOLS, ...ANNOTATE_TOOLS] : [])]
    .filter(([id]) => id !== "select")
    .map(([name, title]) => ({ name, title, options: toolOptions(name, modify).map((o) => ({ ...o })) }));
}

export const knownCommand = (version, name, modify = false) => [...(version === 2 ? TOOLS_V2 : TOOLS_V1), ...(modify ? [...MODIFY_TOOLS, ...ANNOTATE_TOOLS] : [])].some(([id]) => id === name);

// The `prompt` event: the step `text` the client shows (`step` without the tool's name before
// the colon), what it expects next, the options it takes now, and the points in so far (`points`
// a count; `pointsMm` the placed points, mm, of a point tool: a host's tracking needs no copy).
// `expects` is none, pick, point, point-or-distance, or length (a value asked for, e.g. a
// wall's thickness after a typed `t`: a bare number is that length, not a distance).
// `own`: a modify command's own {text, expects, options} (feature "modify"); `modify`: the
// feature is on (a hoop's `c`).
export function promptPayload({ tool, count, params, unit, text = null, pts = [], expects = null, own = null, modify = false }) {
  const full = text ?? own?.text ?? toolPrompt(tool, count, params, unit);
  const colon = full.indexOf(": ");
  const step = colon > 0 && full.startsWith(toolName(tool)) ? full.slice(colon + 2) : full;
  if (own) {
    return {
      command: tool, title: toolName(tool), text: full, step, expects: expects ?? own.expects, options: own.options.map((o) => ({ ...o })),
      inProgress: count > 0, points: count, pointsMm: pts.map((p) => [p[0], p[1]]), canFinish: true,
    };
  }
  const options = toolOptions(tool, modify).filter((o) => o.key !== "u" || count > 0).filter((o) => o.key !== "c" || count >= minPoints(tool));
  return {
    command: tool === "select" ? null : tool,
    title: toolName(tool),
    text: full,
    step,
    expects: expects ?? (tool === "select" ? "none" : PICKS.has(tool) ? "pick" : takesOrtho(tool, count) ? "point-or-distance" : "point"),
    options: options.map((o) => ({ ...o })),
    inProgress: count > 0,
    points: count,
    pointsMm: PICKS.has(tool) ? [] : pts.map((p) => [p[0], p[1]]),
    canFinish: tool !== "select" && (!isMultiPoint(tool) || count === 0 || count >= minPoints(tool)),
  };
}

export const viewOf = (view) => ({ scale: view.scale, panX: view.panX, panY: view.panY, width: view.width, height: view.height });

// `setView(partial)`: scale (> 0), panX and panY in px; the size is the canvas's, not set here.
export function applyViewPatch(view, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) throw new Error("APECADSection.setView: expected an object of scale, panX and panY");
  for (const [key, value] of Object.entries(patch)) {
    if (key !== "scale" && key !== "panX" && key !== "panY") throw new Error(`APECADSection.setView: unknown key "${key}", expected scale, panX or panY`);
    if (typeof value !== "number" || !Number.isFinite(value) || (key === "scale" && !(value > 0))) {
      throw new Error(`APECADSection.setView: ${key} must be a finite number${key === "scale" ? " greater than 0" : ""}, not ${JSON.stringify(value)}`);
    }
  }
  if (patch.scale !== undefined) view.scale = Math.max(0.01, Math.min(40, patch.scale));
  if (patch.panX !== undefined) view.panX = patch.panX;
  if (patch.panY !== undefined) view.panY = patch.panY;
}

// `applyOps(ops, {label})`: a non-empty list of op objects, and a label of at most 200 chars.
export function checkOps(ops, opts) {
  if (!Array.isArray(ops) || ops.length === 0 || ops.some((op) => op === null || typeof op !== "object" || Array.isArray(op))) {
    return "applyOps takes a non-empty list of op objects";
  }
  const label = opts?.label;
  if (label !== undefined && label !== null && (typeof label !== "string" || label.length > 200)) return "applyOps: label must be a string of at most 200 characters";
  return null;
}

// API 5's `input(value)`: a typed line (empty: finish), `{point: [x, y]}` (mm) a point given as
// typed, `{option: key}` one of the prompt's options. Moved out of `apecad-section.js` unchanged.
export async function readInput(value, { finish, submit, point }) {
  if (typeof value === "string") {
    if (value.trim() === "") await finish();
    else await submit(value);
    return { ok: true };
  }
  const pt = value?.point;
  if (Array.isArray(pt) && pt.length === 2 && pt.every((v) => typeof v === "number" && Number.isFinite(v))) {
    await point([pt[0], pt[1]]);
    return { ok: true };
  }
  if (typeof value?.option === "string" && /^[a-z]+$/i.test(value.option)) { await submit(value.option); return { ok: true }; }
  return { ok: false, status: 422, error: { code: "INVALID_ARGUMENT", message: "input takes a typed line, {point: [x_mm, y_mm]} or {option: key}" } };
}
