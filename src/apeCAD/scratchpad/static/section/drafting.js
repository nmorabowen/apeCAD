// AutoCAD-style drafting aids of the 2-D section client (apeSection#436, slice #438): the grid,
// snap and ortho params and their F-keys, ortho, the direct-distance direction, the per-tool
// prompt and finish/cancel hint, and the status row (grid step in mm, toggles, x,y readout).
// No module-scope DOM access: the status row is built from the `doc` and `el` it is given.
// Lengths are millimetres everywhere; the labels say so and nothing is converted.

import { lengthText, parseInput, parseLengthMm, SNAP_PX, snapPoint2D } from "./input-parse.js";
import { barDiameterMm } from "./transport.js";

// The drafting params `create(..., {params})` and `setParam` take, with their defaults. The
// snap step is the grid step (one value, `gridStepMm`).
export const DRAFTING_DEFAULTS = Object.freeze({ gridStepMm: 50, gridSnap: true, gridOn: true, ortho: false });

// AutoCAD's keys: F7 grid display, F8 ortho, F9 snap to the grid.
export const F_KEYS = Object.freeze({ F7: "gridOn", F8: "ortho", F9: "gridSnap" });

const TOGGLES = Object.freeze([["gridOn", "Grid", "F7"], ["gridSnap", "Snap", "F9"], ["ortho", "Ortho", "F8"]]);

const show = (value) => {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};

// The grid step a person can use, in mm: finer or coarser is refused by name.
export const GRID_STEP_MIN_MM = 0.1;
export const GRID_STEP_MAX_MM = 10000;
const GRID_STEP_RANGE = `from ${GRID_STEP_MIN_MM} to ${GRID_STEP_MAX_MM}`;
export const gridStepOk = (v) => typeof v === "number" && Number.isFinite(v) && v >= GRID_STEP_MIN_MM && v <= GRID_STEP_MAX_MM;

// A drafting param with a value it cannot use is refused by name; other keys pass untouched.
export function checkDraftingParam(key, value) {
  if (key === "gridStepMm") {
    if (!gridStepOk(value)) throw new Error(`APECADSection: gridStepMm must be a grid step in mm ${GRID_STEP_RANGE}, not ${show(value)}`);
  } else if (key === "gridSnap" || key === "gridOn" || key === "ortho") {
    if (typeof value !== "boolean") throw new Error(`APECADSection: ${key} must be true or false, not ${show(value)}`);
  }
}

const NAMES = {
  select: "Select", rect: "Rectangle", polygon: "Polygon", opening: "Opening", circle: "Circle", hole: "Hole",
  "wall-chain": "Wall chain", "wall-leg": "Wall leg", cover: "Cover", bar: "Bar", "bar-row": "Bar row",
  "bars-edge": "Edge bars", hoop: "Hoop", crosstie: "Crosstie", delete: "Delete",
  // Feature "modify" (ADR 0043 Errata 2): the modify commands, and a grip's Stretch.
  move: "Move", copy: "Copy", rotate: "Rotate", mirror: "Mirror", erase: "Erase", array: "Array", stretch: "Stretch",
  // Feature "annotations" (ADR 0043 Errata 3): the Construction layer's commands.
  xline: "Construction line", offset: "Offset", dist: "Distance", measuregeom: "Measure",
  dimlinear: "Linear dimension", dimaligned: "Aligned dimension", dimradius: "Radius dimension", dimdiameter: "Diameter dimension",
};
export const toolName = (tool) => NAMES[tool] ?? String(tool);

// Multi-point tools: Enter, Space, right-click or a double-click finishes them; the number is
// the least count of points (bars for a hoop) the finished shape takes.
const MULTI = { polygon: 3, opening: 3, hole: 3, "wall-chain": 2, hoop: 3 };
export const isMultiPoint = (tool) => Object.hasOwn(MULTI, tool);
export const minPoints = (tool) => MULTI[tool] ?? 0;

// A click on the first point (within the snap aperture) finishes these, like Enter.
export const closesOnFirst = (tool, count) => tool !== "hoop" && isMultiPoint(tool) && count >= MULTI[tool];

// Tools whose next point is a segment from the last one: ortho and direct distances act on them.
const SEGMENT = new Set(["polygon", "opening", "hole", "wall-chain", "wall-leg", "bar-row", "circle", "move", "copy", "rotate", "mirror", "array", "stretch", "xline", "dist", "measuregeom", "dimlinear", "dimaligned"]);
export const takesOrtho = (tool, count) => SEGMENT.has(tool) && count >= 1;

// #438: the point a cursor at screen point `sp` gives the active tool. A multi-point tool's first
// point within the snap aperture closes (`closes`); else the snap, then ortho on a grid or raw
// point (an object snap wins over ortho, as in AutoCAD). Moved out of `apecad-section.js`.
export function cursorPoint({ sp, view, scene, params, tool, pts }) {
  const n = pts.length, first = pts[0];
  if (first && closesOnFirst(tool, n)) {
    const fs = view.worldToScreen(first);
    if (Math.hypot(fs[0] - sp[0], fs[1] - sp[1]) <= SNAP_PX) return { point: first.slice(), snapped: true, kind: "vertex", closes: true, id: null, target_id: null, edge_index: null };
  }
  const snap = snapPoint2D(sp, view.screenToWorld(sp), view, scene, { gridStepMm: params.gridStepMm, gridSnap: params.gridSnap });
  if (!params.ortho || !takesOrtho(tool, n) || (snap.snapped && snap.kind !== "grid")) return snap;
  return { ...snap, point: orthoPoint(pts[n - 1], snap.point), ortho: true };
}

// Ortho: the point moved onto the horizontal or the vertical through `from`, whichever is nearer.
export function orthoPoint(from, pt) {
  const dx = pt[0] - from[0], dy = pt[1] - from[1];
  return Math.abs(dx) >= Math.abs(dy) ? [pt[0], from[1]] : [from[0], pt[1]];
}

// The direction a bare typed length goes from `last`: towards the cursor, on an axis under ortho.
// Null when there is no cursor or it sits on `last`.
export function distanceDirection(last, cursor, ortho) {
  if (!Array.isArray(last) || !Array.isArray(cursor)) return null;
  const to = ortho ? orthoPoint(last, cursor) : cursor;
  const d = [to[0] - last[0], to[1] - last[1]];
  return Math.hypot(d[0], d[1]) > 1e-9 ? d : null;
}

// The rubber band of a v1 tool at `cursor`, or null; moved unchanged out of `apecad-section.js`'s
// `updateGhost` (#438, ADR 0023's 600 lines).
export function ghostFor(tool, pts, cursor, params) {
  if (tool === "rect" && pts.length === 1) {
    const [x0, y0] = pts[0], [x1, y1] = cursor;
    return { ring: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] };
  }
  if ((tool === "polygon" || tool === "opening") && pts.length >= 1) return { ring: [...pts, cursor] };
  if ((tool === "wall-chain" || tool === "wall-leg") && pts.length >= 1) return { polyline: [...pts, cursor] };
  if (tool === "bar") return { bars: [{ centre: cursor, diameter_mm: barDiameterMm(params.designation) }] };
  if (tool === "bar-row" && pts.length === 1) {
    const [x0, y0] = pts[0], [x1, y1] = cursor;
    const n = Math.max(2, Number(params.count || 4)), d = barDiameterMm(params.designation), bars = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      bars.push({ centre: [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t], diameter_mm: d });
    }
    return { polyline: [[x0, y0], [x1, y1]], bars };
  }
  return null;
}

// What the active tool asks for next, with the length unit named where a length is typed
// (API 5 `lengthUnit`; mm, and API 4's text, by default).
export function toolPrompt(tool, count, params = {}, unit = "mm") {
  const name = toolName(tool);
  const L = (mm) => (unit === "mm" ? String(mm) : lengthText(mm, unit));
  const typedFirst = `or type x,y (${unit})`;
  const next = `or type a distance (${unit}) toward the cursor, or @dx,dy (${unit})`;
  switch (tool) {
    case "select": return "Select: click an object, or pick a tool to draw";
    case "delete": return "Delete: click an object to delete it";
    case "rect": return count ? `Rectangle: click the opposite corner, or type @dx,dy (${unit})` : `Rectangle: click the first corner, ${typedFirst}`;
    case "circle": return count ? `Circle: click a point on the circle, or type the radius (${unit})` : `Circle: click the centre, ${typedFirst}`;
    case "polygon": case "opening": case "hole":
      if (!count) return `${name}: click the first point, ${typedFirst}`;
      return `${name}: click the next point, ${next}` + (closesOnFirst(tool, count) ? "; click the first point to close" : "");
    case "wall-chain": {
      const t = `t ${L(Number(params.thickness_mm || 250))} (${unit}) sets the thickness`;
      if (!count) return `Wall chain: click the first axis point, ${typedFirst}; ${t}`;
      // AddWallChain has no closed axis: a click on the start ends the chain open (#438 review).
      return `Wall chain: click the next axis point, ${next}; ${t}` + (closesOnFirst(tool, count) ? "; a click on the start finishes (open chain)" : "");
    }
    case "wall-leg": return count ? `Wall leg: click the end of the axis, ${next}` : `Wall leg: click the start of the axis, ${typedFirst}`;
    case "cover": return `Cover: click a face to set its cover (${L(Number(params.cover_mm || 25))} ${unit})`;
    case "bar": return `Bar ${params.designation || ""}: click to place a bar, ${typedFirst}`.replace("  ", " ");
    case "bar-row": return count ? `Bar row: click the last bar centre, ${next}` : `Bar row: click the first bar centre, ${typedFirst}`;
    case "bars-edge": return "Edge bars: click a face edge";
    case "hoop": return "Hoop: click the bars in order; click the first bar again to close";
    case "crosstie": return count ? "Crosstie: click the second bar" : "Crosstie: click the first bar";
    default: return `Tool: ${tool}`;
  }
}

// How to finish and how to cancel, for whichever tool is active (the status row shows it always).
export function toolHint(tool, count) {
  const name = toolName(tool);
  if (tool === "select") return "Select: Delete removes the selection · Esc clears it";
  if (isMultiPoint(tool) && count > 0) return `${name}: Enter, Space, right-click or double-click finishes · Esc cancels`;
  if (count > 0) return `${name}: Esc cancels this shape · Enter, Space or right-click ends ${name}`;
  return `${name}: Enter, Space or right-click ends ${name} · Esc cancels`;
}

const fmt = (v) => {
  const r = Math.round(v * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
};
export const readoutText = (pt, unit = "mm") => {
  const f = (v) => (unit === "mm" ? fmt(v) : lengthText(v, unit));
  return Array.isArray(pt) ? `x ${f(pt[0])} ${unit}, y ${f(pt[1])} ${unit}` : `x – ${unit}, y – ${unit}`;
};

// The status row: the finish/cancel hint, the x,y readout, the grid step in mm and the Grid,
// Snap and Ortho toggles. `setParam(key, value)` is the editor's own (it validates and redraws);
// `say(text)` shows a refusal in the prompt.
export function createDraftingBar({ doc, el, params, setParam, say, readOnly = false, home = null, unit: firstUnit = "mm" }) {
  let unit = firstUnit;
  const node = el(doc, "div", "apecad-section-drafting");
  const hint = el(doc, "span", "apecad-section-hint", "");
  const readout = el(doc, "span", "apecad-section-readout", readoutText(null, unit));
  const stepLabel = el(doc, "label", "apecad-section-grid-label", `Grid step (${unit})`);
  const stepInput = el(doc, "input", "apecad-section-grid-step");
  stepInput.type = "text";
  stepInput.inputMode = "decimal";
  stepInput.title = `Grid and snap step, in ${unit}`;
  const buttons = new Map();
  node.appendChild(hint);
  node.appendChild(readout);
  stepLabel.appendChild(stepInput);
  node.appendChild(stepLabel);
  for (const [key, label, fkey] of TOGGLES) {
    const btn = el(doc, "button", "apecad-section-toggle", `${label} ${fkey}`);
    btn.type = "button";
    btn.dataset.param = key;
    btn.title = `${label} on or off (${fkey})`;
    btn.addEventListener("click", () => setParam(key, !params[key]));
    keepFocusOnPress(btn, doc, home);
    buttons.set(key, btn);
    node.appendChild(btn);
  }
  const applyStep = () => {
    const raw = String(stepInput.value ?? "").trim();
    const value = unit === "mm" ? Number(raw) : parseLengthMm(raw, unit);
    if (raw === "" || !gridStepOk(value)) {
      say(`Grid step: ${show(raw)} is not a grid step in mm ${GRID_STEP_RANGE}`);
      stepInput.value = unit === "mm" ? String(params.gridStepMm) : lengthText(params.gridStepMm, unit);
      return;
    }
    if (value !== params.gridStepMm) setParam("gridStepMm", value);
  };
  stepInput.addEventListener("change", applyStep);
  stepInput.addEventListener("keydown", (evt) => {
    if (evt.key !== "Enter") return;
    if (typeof evt.preventDefault === "function") evt.preventDefault();
    applyStep();
  });
  if (readOnly) stepInput.disabled = true;

  function refresh() {
    stepInput.value = unit === "mm" ? String(params.gridStepMm) : lengthText(params.gridStepMm, unit);
    for (const [key, btn] of buttons) {
      btn.classList.toggle("active", params[key] === true);
      if (typeof btn.setAttribute === "function") btn.setAttribute("aria-pressed", String(params[key] === true));
    }
  }
  refresh();
  return {
    node, stepInput, buttons, refresh,
    setHint: (text) => { hint.textContent = text; },
    setReadout: (pt) => { readout.textContent = readoutText(pt, unit); },
    // `setLengthUnit`: the step's label and title, its value and the readout in the new unit.
    setUnit(next) {
      unit = next;
      stepLabel.textContent = `Grid step (${unit})`;
      stepLabel.appendChild(stepInput);
      stepInput.title = `Grid and snap step, in ${unit}`;
      readout.textContent = readoutText(null, unit);
      refresh();
    },
    readout: () => readout.textContent,
  };
}

// What a submitted command line asks for: {kind: "point", point} | "thickness" | "close" | "undo"
// | "ask-thickness" | "say", with a `message` for the last two. `t` alone asks for the thickness
// (so Space can submit it, AutoCAD-style); the next line is the thickness in mm. A bare length
// goes from `last` toward `cursor` (on an axis under `ortho`); with no direction it is refused by
// name instead of dropped. `state`: {pendingThickness, last, cursor, ortho, thickness_mm}.
export function readCommand(raw, state) {
  const text = String(raw ?? "").trim();
  const unit = state.unit || "mm", L = (mm) => (unit === "mm" ? String(mm) : lengthText(mm, unit));
  if (state.pendingThickness) {
    const t = parseLengthMm(text, unit);
    return t > 0 ? { kind: "thickness", thickness_mm: t } : { kind: "say", message: `Thickness: ${show(text)} is not a length in ${unit} greater than 0` };
  }
  if (/^t(hickness)?$/i.test(text)) {
    return { kind: "ask-thickness", message: `Thickness (${unit}) <${L(state.thickness_mm)}>: type the wall thickness in ${unit}` };
  }
  const parsed = parseInput(text, state.last, distanceDirection(state.last, state.cursor, state.ortho), unit);
  if (parsed.kind === "command") return { kind: parsed.command };
  if (parsed.kind === "thickness") return { kind: "thickness", thickness_mm: parsed.thickness_mm };
  if (parsed.kind === "point") return { kind: "point", point: parsed.point };
  if (parsed.kind === "length") {
    return { kind: "say", message: state.last ? `${L(parsed.length_mm)} ${unit}: move the cursor away from the last point to show the direction, then type the distance`
      : `${L(parsed.length_mm)} ${unit}: place a first point (click, or type x,y in ${unit}) before a distance` };
  }
  return { kind: "say", message: parsed.message };
}

// The editor's keys, wherever focus is inside the container (#438). `ctx`: {cmdInput, stepInput,
// readOnly, undo, redo, cancel, finish, toggle(param), deleteSelection, typeIntoCommandLine(ch)}.
// Ctrl/Cmd+Z undoes (with Shift redoes), Ctrl/Cmd+Y redoes, Esc cancels, Enter or Space finishes,
// Delete or Backspace deletes the selection, F7/F8/F9 toggle grid/ortho/snap, and any other
// printable key typed on the canvas goes to the command line. In the command line, Enter, Space
// and Esc are its own (`commandKey`); Delete, Backspace and printable keys edit its text.
export function routeKey(evt, ctx) {
  const key = evt.key || "";
  const prevent = () => { if (typeof evt.preventDefault === "function") evt.preventDefault(); };
  const target = evt.target ?? null;
  const tag = String(target?.tagName || "").toUpperCase();
  // The command line, the grid step, or any other text field: its keys edit its text.
  const field = target === ctx.cmdInput || target === ctx.stepInput || tag === "INPUT" || tag === "TEXTAREA"
    || tag === "SELECT" || target?.isContentEditable === true;
  // AltGr (`@` on Spanish and Latin-American layouts) is a character, not a shortcut: Chrome on
  // Windows reports it as Ctrl+Alt, and as the AltGraph modifier where it can.
  const altGr = (typeof evt.getModifierState === "function" && evt.getModifierState("AltGraph") === true) || (evt.ctrlKey && evt.altKey);
  const mod = (evt.ctrlKey || evt.metaKey) && !altGr;
  if (Object.hasOwn(F_KEYS, key)) { prevent(); ctx.toggle(F_KEYS[key]); return; }
  if (typeof ctx.aidKey === "function" && ctx.aidKey(key)) { prevent(); return; } // F3, F10, F11 (feature "osnap")
  if (mod && key.toLowerCase() === "z") { prevent(); if (evt.shiftKey) ctx.redo(); else ctx.undo(); return; }
  if (mod && key.toLowerCase() === "y") { prevent(); ctx.redo(); return; }
  if (key === "Escape" && target !== ctx.cmdInput) { ctx.cancel(); return; } // the command line's is `commandKey`'s
  // Feature "selection" (ADR 0043 Errata 2): Ctrl+A selects all, Shift+Space cycles the objects
  // under the cursor; absent from `ctx`, the keys act as API 4.
  if (mod && key.toLowerCase() === "a" && typeof ctx.selectAll === "function" && !field) { prevent(); ctx.selectAll(); return; }
  if (key === " " && evt.shiftKey && !field && typeof ctx.cycle === "function" && ctx.cycle()) { prevent(); return; }
  if (field) return; // the command line's Enter/Space are `commandKey`'s; the rest edit text
  if (tag === "BUTTON" && (key === "Enter" || key === " ")) return; // a focused button presses itself
  if (key === "Enter" || key === " ") { prevent(); ctx.finish(); return; }
  if (key === "Delete" || key === "Backspace") { if (!ctx.readOnly) ctx.deleteSelection(); return; }
  if (key.length === 1 && !mod && (altGr || !evt.altKey) && !ctx.readOnly) { prevent(); ctx.typeIntoCommandLine(key); }
}

// A mouse press on one of the editor's buttons does not take the focus (#438 review): the focus
// stays in the editor, so Enter and Space go on finishing the drawing instead of pressing the
// button again. Focus that sat on a button, or outside the editor, moves to `home`. Tab still
// reaches every button, and Enter or Space then presses it.
export function keepFocusOnPress(btn, doc, home) {
  btn.addEventListener("mousedown", (evt) => {
    if (typeof evt.preventDefault === "function") evt.preventDefault();
    const active = doc?.activeElement ?? null;
    const inside = active != null && typeof home?.contains === "function" && home.contains(active);
    if ((!inside || String(active.tagName || "").toUpperCase() === "BUTTON") && typeof home?.focus === "function") home.focus({ preventScroll: true });
  });
}

// Enter, Space and Esc in the command line: a non-empty line is submitted first (Space never
// inserts a space); an empty one finishes; Esc clears the line and cancels. The event stops
// here, so the container's `routeKey` does not act on it a second time.
export function commandKey(evt, ctx) {
  const key = evt.key || "";
  if (key !== "Enter" && key !== " " && key !== "Escape") return;
  if (typeof evt.preventDefault === "function") evt.preventDefault();
  if (typeof evt.stopPropagation === "function") evt.stopPropagation();
  const raw = String(ctx.cmdInput.value ?? "");
  ctx.cmdInput.value = "";
  if (key === "Escape") ctx.cancel();
  else if (raw.trim()) ctx.submit(raw);
  else ctx.finish();
}
