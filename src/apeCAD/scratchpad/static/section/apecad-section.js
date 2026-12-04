// Embeddable 2-D Canvas section & rebar client (ADR 0026, stages C7 & C9; overlay ADR 0041;
// v2 editing C5-S4, `tools-v2.js`).
// Zero CDN URLs, no innerHTML, no module-scope DOM access.

import { createViewport, hitTestSection, renderSectionCanvas } from "./canvas2d.js";
import { displayList, entityTitle } from "./display2d.js";
import { chromeOptions, el, getDoc } from "./dom-kit.js";
import {
  checkDraftingParam, closesOnFirst, commandKey, createDraftingBar, DRAFTING_DEFAULTS, ghostFor, isMultiPoint,
  keepFocusOnPress, minPoints, orthoPoint, readCommand, routeKey, takesOrtho, toolHint, toolName, toolPrompt,
} from "./drafting.js";
import { paintCentroid, parseGlyphs } from "./glyphs.js";
import { parseInput, SNAP_PX, snapPoint2D } from "./input-parse.js";
import { createOverlayController, MAX_OVERLAY_PRIMITIVES, parseOverlay } from "./overlay.js";
import { createV2Tools, editVersion, followWithDraft, refusalText, TOOLS_V2 } from "./tools-v2.js";
import { buildDraftFromScene, httpTransport, mockTransport, normalizeScene, v1DraftOrNull } from "./transport.js";

export const API_VERSION = 4; // 3 adds {version: 2} editing (C5-S4); 4 sync, chrome, setGlyphs (C8a)
export { httpTransport, MAX_OVERLAY_PRIMITIVES, mockTransport, parseInput, parseOverlay, snapPoint2D };

const TOOLS = [
  ["select", "Select"], ["rect", "Rectangle"], ["polygon", "Polygon"], ["opening", "Opening"],
  ["wall-chain", "Wall chain"], ["wall-leg", "Wall leg"], ["cover", "Cover"],
  ["bar", "Bar"], ["bar-row", "Bar row"], ["bars-edge", "Edge bars"],
  ["hoop", "Hoop"], ["crosstie", "Crosstie"], ["delete", "Delete"],
];

export function create(container, opts = {}) {
  if (!container || typeof container !== "object") {
    throw new Error("APECADSection.create requires a container element");
  }
  const version = editVersion(opts.version);
  if (version === 2 && typeof opts.transport !== "function") {
    throw new Error("APECADSection.create: version 2 needs a transport; mockTransport is v1 only");
  }
  const chrome = chromeOptions(opts.chrome);
  const doc = getDoc(container);
  const readOnly = Boolean(opts.readOnly);
  const onChange = typeof opts.onChange === "function" ? opts.onChange : null;
  const transport = typeof opts.transport === "function" ? opts.transport : mockTransport(opts.initialDraft || null);

  let scene = normalizeScene(null);
  let currentDraft = buildDraftFromScene(scene);
  let activeTool = "select";
  const selectedIds = new Set();
  let gesturePts = [];
  let gestureBarIds = [];
  let snapState = null;
  let ghostState = null;
  let panDrag = null;
  let disposed = false;
  let opEpoch = 0;
  let landedSeq = 0; // v2: +1 each time a change is known to have landed (an ok apply/undo/redo/load/seed)
  let docRevision = 0; // the transport's `revision` when it sends one, else a count of edits; never lowered
  let glyphs = { centroid_mm: null }, syncTicket = 0, syncShown = 0;
  let pendingThickness = false, promptSerial = 0, cursorSp = null; // #438: `t` asked; prompt writes; last cursor (px)

  const params = {
    b_mm: 400, h_mm: 600, thickness_mm: 250, cover_mm: 25, tie_diameter_mm: 10, bar_diameter_mm: 16,
    material: "concrete", designation: "Ø16", hoop_designation: "Ø10", spacing_mm: 150, count: 4,
    hooks: "135", crosstie_hooks: "135-135", ...DRAFTING_DEFAULTS,
    ...(opts.params || {}),
  };
  for (const [key, value] of Object.entries(params)) checkDraftingParam(key, value);

  if (container.tabIndex === undefined || container.tabIndex < 0) container.tabIndex = 0;

  const root = el(doc, "div", "apecad-section-root");
  const toolbar = el(doc, "div", "apecad-section-toolbar");
  const stage = el(doc, "div", "apecad-section-stage");
  const canvas = el(doc, "canvas", "apecad-section-canvas");
  const sidebar = el(doc, "div", "apecad-section-sidebar");
  const propsBox = el(doc, "div", "apecad-section-props");
  const warnBox = el(doc, "div", "apecad-section-warnings");
  const overlayBox = el(doc, "div", "apecad-section-overlay");
  const bottomBar = el(doc, "div", "apecad-section-bottom");
  const promptLabel = el(doc, "span", "apecad-section-prompt", "Ready");
  const cmdInput = el(doc, "input", "apecad-section-cmd");
  cmdInput.type = "text";
  cmdInput.placeholder = "x,y (mm)  @dx,dy  @r<deg  500 (mm)  t 250 (mm)  c  u";
  if (readOnly) cmdInput.disabled = true;
  const statusLabel = el(doc, "span", "apecad-section-status", "0 bars");

  const toolButtons = new Map();
  const button = (label, onClick, data = {}) => {
    const btn = el(doc, "button", "apecad-section-btn", label);
    btn.type = "button";
    Object.assign(btn.dataset, data);
    btn.addEventListener("click", onClick);
    keepFocusOnPress(btn, doc, container); // Enter and Space go on drawing (#438 review)
    toolbar.appendChild(btn);
    return btn;
  };
  if (!readOnly) {
    for (const [id, label] of version === 2 ? TOOLS_V2 : TOOLS) toolButtons.set(id, button(label, () => setTool(id), { tool: id }));
    button("Undo", () => { void undo(); });
    button("Redo", () => { void redo(); });
    if (version === 2) button("Explode", () => { void v2?.explode(); }, { action: "explode" });
  }
  button("Fit", () => fitView());

  stage.appendChild(canvas);
  sidebar.appendChild(propsBox);
  sidebar.appendChild(warnBox);
  sidebar.appendChild(overlayBox);
  if (chrome.sidebar) stage.appendChild(sidebar);
  bottomBar.appendChild(promptLabel);
  bottomBar.appendChild(cmdInput);
  bottomBar.appendChild(statusLabel);
  const say = (text) => { promptSerial += 1; promptLabel.textContent = text; };
  const drafting = createDraftingBar({ doc, el, params, setParam, say, readOnly, home: container });
  bottomBar.appendChild(drafting.node); // the status row: hint, x,y readout, grid step, toggles
  if (chrome.toolbar) root.appendChild(toolbar);
  root.appendChild(stage);
  root.appendChild(bottomBar);
  if (typeof container.appendChild === "function") container.appendChild(root);
  else if (Array.isArray(container.children)) container.children.push(root);
  else container.children = [root];

  const view = createViewport(canvas);
  const v2 = version === 2 ? createV2Tools({
    getScene: () => scene, params, selectedIds, applyOp,
    gesture: () => gesturePts,
    clearGesture: () => { gesturePts = []; ghostState = null; },
    prompt: say,
    hitAt: (pt) => hitTestSection(view.worldToScreen(pt), view, scene),
  }) : null;
  const overlay = createOverlayController({
    doc, el, box: overlayBox, getRevision: () => docRevision, onChange: () => redraw(),
  });

  function updateStatusAndProps() {
    const nFaces = (scene.concrete_faces || []).length + (scene.section_faces || []).length;
    const nBars = (scene.bars || []).length;
    const nHoops = (scene.hoops || []).length;
    const nTies = (scene.crossties || []).length;
    const notDrawn = displayList(scene).notDrawn.map((n) => ({ code: "not-drawn", message: n.message }));
    const warns = [...(scene.warnings || currentDraft?.warnings || []), ...notDrawn];
    statusLabel.textContent = `${nFaces} face · ${nBars} bar · ${nHoops} hoop · ${nTies} tie` + (warns.length ? ` · WARN ${warns.length}` : "");
    if (typeof warnBox.replaceChildren === "function") {
      warnBox.replaceChildren(...warns.map((w) => el(doc, "div", "apecad-section-warn-item", `[${w.code || "WARN"}] ${w.message || ""}`)));
    }
    const selId = selectedIds.values().next().value;
    let title = `Tool: ${activeTool} · Bar ${params.designation}`;
    if (selId != null) title = entityTitle(scene, selId) ?? title;
    const lines = v2?.props() ?? [title];
    if (typeof propsBox.replaceChildren === "function") {
      propsBox.replaceChildren(...lines.map((line, i) => el(doc, "div", i ? "apecad-section-prop" : "apecad-section-prop-title", line)));
    }
  }

  function redraw() {
    if (disposed) return;
    const centroid = glyphs.centroid_mm;
    renderSectionCanvas(canvas, view, {
      scene, selectedIds, snap: snapState, ghost: ghostState, gridOn: params.gridOn, gridStepMm: params.gridStepMm,
      drawOverlay: overlay.active ? (ctx, v) => overlay.paint(ctx, v, "field") : null,
      drawMarkers: overlay.active ? (ctx, v) => overlay.paint(ctx, v, "markers") : null, // over the ink (C8b)
      drawGlyphs: centroid ? (ctx, v) => paintCentroid(ctx, v, centroid) : null, // over the section ink (C8b)
    });
    updateStatusAndProps();
    overlay.refresh();
  }

  function syncResponse(res, emitChange, edits = emitChange) {
    if (!res || !res.ok) {
      say(version === 2 ? refusalText(res) : res?.error?.message || "Operation refused");
      return res;
    }
    // API 4: the revision is monotonic. An older reply (a late apply, a late sync) is not painted
    // and leaves the draft alone, so the screen and getDraft() never come from different replies.
    if (!Number.isInteger(res.revision)) docRevision += edits ? 1 : 0;
    else if (res.revision < docRevision) return { ...res, stale: true };
    else docRevision = res.revision;
    if (res.scene) scene = normalizeScene(res.scene);
    // `draft: null` (v1 cannot say the document) stays null: never a v1 draft that drops a v2 entity.
    currentDraft = res.draft !== undefined ? res.draft : v1DraftOrNull(scene, res.document);
    if (res.warnings && !scene.warnings?.length) scene.warnings = res.warnings;
    redraw();
    if (emitChange && onChange && currentDraft) onChange(currentDraft);
    return res;
  }

  // v2 mode: a change is followed by `draft` at version 2, the draft getDraft and onChange carry
  // (`tools-v2.js::followWithDraft`). The draft of the change that landed as `landed` is kept iff
  // no newer change has landed since; a newer attempt that is refused or throws changes nothing.
  // Each call site awaits it only when `version === 2`, so v1 mode keeps its timing too.
  // `landedSeq` counts in both modes: `sync()` drops its reply when a change lands meanwhile.
  const landing = (res) => (res && res.ok ? (landedSeq += 1) : landedSeq);
  const withDraft = (res, landed) => followWithDraft(transport, res, () => landedSeq === landed && !disposed);

  function syncChange(res, emitChange, edits = emitChange) {
    if (res?.stale) return res; // a newer change owns the screen and the draft
    const out = syncResponse(res, emitChange, edits);
    if (out?.draft_refusal && !out.stale) say(refusalText({ error: out.draft_refusal }));
    return out;
  }

  async function applyOp(opOrOps) {
    if (readOnly) return { ok: false, status: 422, error: { code: "READ_ONLY", message: "Editor is read-only" } };
    opEpoch += 1;
    const list = Array.isArray(opOrOps) ? opOrOps : [opOrOps];
    let lastOk = null, landed = landedSeq;
    for (const op of list) {
      let res;
      try {
        res = await transport({ action: "apply", op });
      } catch (err) {
        if (lastOk) syncChange(version === 2 ? await withDraft(lastOk, landed) : lastOk, true); // the ops that landed still show, then it throws
        throw err;
      }
      if (!res || !res.ok) {
        // The ops before the refused one are applied: show them (and move the revision) first.
        if (lastOk) syncChange(version === 2 ? await withDraft(lastOk, landed) : lastOk, true);
        return syncResponse(res, false);
      }
      lastOk = res;
      landed = landing(res);
    }
    return syncChange(version === 2 ? await withDraft(lastOk, landed) : lastOk, true);
  }

  async function undo() {
    if (readOnly) return { ok: false, status: 422, error: { code: "READ_ONLY", message: "Editor is read-only" } };
    if (gesturePts.length > 0) {
      gesturePts.pop();
      updateGhost(gesturePts[gesturePts.length - 1] || null);
      showPrompt();
      redraw();
      return { ok: true, status: 200, gesture_undo: true };
    }
    opEpoch += 1;
    const raw = await transport({ action: "undo" });
    const landed = landing(raw), res = version === 2 ? await withDraft(raw, landed) : raw;
    return syncChange(res, Boolean(res && res.ok));
  }

  async function redo() {
    if (readOnly) return { ok: false, status: 422, error: { code: "READ_ONLY", message: "Editor is read-only" } };
    opEpoch += 1;
    const raw = await transport({ action: "redo" });
    const landed = landing(raw), res = version === 2 ? await withDraft(raw, landed) : raw;
    return syncChange(res, Boolean(res && res.ok));
  }

  async function loadVia(action, payload) { // `load` or `seed`: an edit that fits the view
    opEpoch += 1;
    const raw = await transport({ action, payload });
    const landed = landing(raw), out = syncChange(version === 2 ? await withDraft(raw, landed) : raw, false, true);
    if (out && out.ok) view.fit(scene);
    redraw();
    return out;
  }
  const loadDraft = (payload) => loadVia("load", payload);
  const loadSeed = (seedPayload) => loadVia("seed", seedPayload);

  // API 4: re-read the scene, then (v2) the draft. Never refits, fires onChange or counts an edit. The reply
  // is dropped (`stale: true`) under a newer revision or sync; with no revision, when a change landed.
  async function sync() {
    const seq = landedSeq, ticket = ++syncTicket;
    const raw = await transport({ action: "scene" });
    const fresh = () => !disposed && ticket > syncShown && (Number.isInteger(raw?.revision) ? raw.revision >= docRevision : landedSeq === seq);
    const res = version === 2 ? await followWithDraft(transport, raw, fresh) : raw;
    if (raw?.ok && !fresh()) return { ...res, stale: true };
    const out = syncChange(res, false, false);
    if (out?.ok && !out.stale) { syncShown = ticket; opEpoch += 1; } // the opening scene yields to it
    return out;
  }

  function setTool(toolName) {
    if (readOnly && toolName !== "select") return;
    activeTool = toolName || "select";
    gesturePts = [];
    gestureBarIds = [];
    ghostState = null;
    v2?.reset();
    pendingThickness = false;
    for (const [id, btn] of toolButtons.entries()) btn.classList.toggle("active", id === activeTool);
    showPrompt();
    redraw();
  }

  // #438: the step prompt (a refusal stays until the next step), and the finish/cancel hint.
  const gestureCount = () => (activeTool === "hoop" || activeTool === "crosstie" ? gestureBarIds.length : gesturePts.length);
  function showPrompt() {
    say(toolPrompt(activeTool, gestureCount(), params));
    drafting.setHint(toolHint(activeTool, gestureCount()));
    followCursor();
  }

  // #438 review: the readout, the ghost and the typed-distance direction follow a param or a
  // gesture change at the last cursor position, not only the next mouse move.
  function followCursor() {
    if (!cursorSp || panDrag) return;
    snapState = pointAt(cursorSp);
    drafting.setReadout(snapState.point);
    updateGhost(snapState.point);
  }

  function setParam(key, value) {
    checkDraftingParam(key, value);
    params[key] = value;
    drafting.refresh();
    followCursor();
    redraw();
  }
  function fitView() { view.fit(scene); redraw(); }
  function resize() { view.resize(); redraw(); }

  function updateGhost(cursorWorld) {
    if (!cursorWorld) { ghostState = null; return; }
    const v2Ghost = v2?.ghost(activeTool, cursorWorld);
    ghostState = v2Ghost !== undefined ? v2Ghost : ghostFor(activeTool, gesturePts, cursorWorld, params);
  }

  async function commitPolygonOrChain() {
    if (v2 && (await v2.commit(activeTool))) return;
    if ((activeTool === "polygon" || activeTool === "opening") && gesturePts.length >= 3) {
      const pts = gesturePts.slice();
      gesturePts = [];
      ghostState = null;
      if (activeTool === "opening") {
        const faceId = scene.concrete_faces[0]?.id;
        if (faceId != null) await applyOp({ op: "AddOpening", face_id: faceId, polygon: pts });
      } else {
        await applyOp({ op: "AddSectionOutline", point_ids: pts.map((p) => ({ xyz: [p[0], p[1], 0] })), material: String(params.material || "concrete") });
      }
    } else if (activeTool === "wall-chain" && gesturePts.length >= 2) {
      const pts = gesturePts.slice();
      gesturePts = [];
      ghostState = null;
      await applyOp({ op: "AddWallChain", point_ids: pts.map((p) => ({ xyz: [p[0], p[1], 0] })), thickness_mm: [Number(params.thickness_mm || 250)], material: String(params.material || "concrete") });
    } else if (activeTool === "hoop" && gestureBarIds.length >= 3) {
      const ids = gestureBarIds.slice();
      gestureBarIds = [];
      await applyOp({ op: "AddHoop", bar_ids: ids, designation: String(params.hoop_designation || "Ø10"), spacing_mm: Number(params.spacing_mm || 100), hooks: String(params.hooks || "135") });
    }
  }

  // A point, then the next step's prompt; a message the step posted (a refusal) stays instead.
  async function handlePointInput(pt, hit = null, typed = false) {
    if (readOnly) return;
    const serial = promptSerial;
    await pointInput(pt, hit, typed);
    if (promptSerial === serial) showPrompt();
    else { drafting.setHint(toolHint(activeTool, gestureCount())); followCursor(); }
    redraw();
  }

  async function pointInput(pt, hit, typed) {
    if (v2 && (await v2.point(activeTool, pt, typed ? v2.hitAt(pt) : hit))) { redraw(); return; }
    if (activeTool === "select") {
      selectedIds.clear();
      if (hit && hit.id != null) selectedIds.add(hit.id);
      redraw();
    } else if (activeTool === "delete") {
      const id = hit?.id ?? selectedIds.values().next().value;
      if (id != null) { selectedIds.delete(id); await applyOp({ op: "Delete", entity_ids: [id] }); }
    } else if (activeTool === "rect") {
      gesturePts.push(pt);
      if (gesturePts.length >= 2) {
        const [p0, p1] = gesturePts;
        gesturePts = [];
        ghostState = null;
        const x0 = Math.min(p0[0], p1[0]), x1 = Math.max(p0[0], p1[0]);
        const y0 = Math.min(p0[1], p1[1]), y1 = Math.max(p0[1], p1[1]);
        if (x1 > x0 && y1 > y0) {
          await applyOp({ op: "AddSectionOutline", point_ids: [{ xyz: [x0, y0, 0] }, { xyz: [x1, y0, 0] }, { xyz: [x1, y1, 0] }, { xyz: [x0, y1, 0] }], material: String(params.material || "concrete") });
        }
      }
      redraw();
    } else if (activeTool === "polygon" || activeTool === "opening" || activeTool === "wall-chain") {
      gesturePts.push(pt);
      redraw();
    } else if (activeTool === "wall-leg") {
      gesturePts.push(pt);
      if (gesturePts.length >= 2) {
        const [s, e] = gesturePts;
        gesturePts = [];
        ghostState = null;
        const faceId = scene.concrete_faces[0]?.id;
        if (faceId != null) {
          await applyOp({ op: "AddWallLeg", face_id: faceId, start_id: { xyz: [s[0], s[1], 0] }, end_id: { xyz: [e[0], e[1], 0] }, thickness_mm: Number(params.thickness_mm || 250) });
        } else {
          await applyOp({ op: "AddWallChain", point_ids: [{ xyz: [s[0], s[1], 0] }, { xyz: [e[0], e[1], 0] }], thickness_mm: [Number(params.thickness_mm || 250)], material: String(params.material || "concrete") });
        }
      }
      redraw();
    } else if (activeTool === "cover") {
      const faceId = hit?.kind === "ConcreteFace" ? hit.id : scene.concrete_faces[0]?.id;
      if (faceId != null) {
        await applyOp({ op: "SetCover", face_id: faceId, cover_mm: Number(params.cover_mm || 25), tie_diameter_mm: Number(params.tie_diameter_mm || 10), bar_diameter_mm: Number(params.bar_diameter_mm || 16) });
      }
    } else if (activeTool === "bar") {
      await applyOp({ op: "AddBar", x_mm: pt[0], y_mm: pt[1], designation: String(params.designation || "Ø16") });
    } else if (activeTool === "bar-row") {
      gesturePts.push(pt);
      if (gesturePts.length >= 2) {
        const [p0, p1] = gesturePts;
        gesturePts = [];
        ghostState = null;
        await applyOp({ op: "AddBarRow", start_x_mm: p0[0], start_y_mm: p0[1], end_x_mm: p1[0], end_y_mm: p1[1], designation: String(params.designation || "Ø16"), count: Number(params.count || 4) });
      }
      redraw();
    } else if (activeTool === "bars-edge") {
      const faceId = hit?.target_id ?? (hit?.kind === "ConcreteFace" ? hit.id : scene.concrete_faces[0]?.id);
      const edgeIdx = hit?.edge_index ?? snapState?.edge_index ?? 0;
      if (faceId != null) {
        await applyOp({ op: "AddBarsAlongEdge", face_id: faceId, edge_index: Number(edgeIdx), designation: String(params.designation || "Ø16"), count: Number(params.count || 4) });
      }
    } else if (activeTool === "hoop") {
      const barId = hit?.kind === "Bar" ? hit.id : snapState?.kind === "bar" ? snapState.id : null;
      if (barId != null) {
        if (gestureBarIds.length >= 3 && gestureBarIds[0] === barId) await commitPolygonOrChain();
        else if (!gestureBarIds.includes(barId)) gestureBarIds.push(barId);
      }
      redraw();
    } else if (activeTool === "crosstie") {
      const barId = hit?.kind === "Bar" ? hit.id : snapState?.kind === "bar" ? snapState.id : null;
      if (barId != null && !gestureBarIds.includes(barId)) {
        gestureBarIds.push(barId);
        if (gestureBarIds.length >= 2) {
          const [a, b] = gestureBarIds;
          gestureBarIds = [];
          await applyOp({ op: "AddCrosstie", bar_a_id: a, bar_b_id: b, designation: String(params.hoop_designation || "Ø10"), spacing_mm: Number(params.spacing_mm || 100), hooks: String(params.crosstie_hooks || "135-135") });
        }
      }
      redraw();
    }
  }

  function canvasCoords(evt) {
    const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
    return [(evt.clientX ?? evt.offsetX ?? 0) - rect.left, (evt.clientY ?? evt.offsetY ?? 0) - rect.top];
  }

  // #438: the point a cursor at `sp` gives. A multi-point tool's first point within the snap
  // aperture closes (`closes`); else the snap, then ortho on a grid or raw point (an object snap
  // wins over ortho, as in AutoCAD).
  function pointAt(sp) {
    const n = gesturePts.length, first = gesturePts[0];
    if (first && closesOnFirst(activeTool, n)) {
      const fs = view.worldToScreen(first);
      if (Math.hypot(fs[0] - sp[0], fs[1] - sp[1]) <= SNAP_PX) return { point: first.slice(), snapped: true, kind: "vertex", closes: true, id: null, target_id: null, edge_index: null };
    }
    const snap = snapPoint2D(sp, view.screenToWorld(sp), view, scene, { gridStepMm: params.gridStepMm, gridSnap: params.gridSnap });
    if (!params.ortho || !takesOrtho(activeTool, n) || (snap.snapped && snap.kind !== "grid")) return snap;
    return { ...snap, point: orthoPoint(gesturePts[n - 1], snap.point), ortho: true };
  }

  const onMouseMove = (evt) => {
    const sp = canvasCoords(evt);
    if (panDrag) { view.panBy(sp[0] - panDrag[0], sp[1] - panDrag[1]); panDrag = sp; redraw(); return; }
    cursorSp = sp;
    followCursor();
    redraw();
  };

  const onMouseDown = (evt) => {
    if (evt.button === 1 || (evt.button === 0 && evt.altKey)) { panDrag = canvasCoords(evt); return; }
    if (evt.button !== 0) return;
    // The second press of a double-click finishes a multi-point tool; the first placed the point.
    if ((evt.detail ?? 1) >= 2 && isMultiPoint(activeTool)) { if (gestureCount() > 0) void finish(); return; }
    const sp = (cursorSp = canvasCoords(evt));
    snapState = pointAt(sp);
    if (snapState.closes) { void finish(); return; }
    void handlePointInput(snapState.point, hitTestSection(sp, view, scene));
  };

  const onContextMenu = (evt) => { // right-click finishes, like Enter; no browser menu on the canvas
    if (typeof evt.preventDefault === "function") evt.preventDefault();
    void finish();
  };

  const onMouseUp = () => { panDrag = null; };
  const onWheel = (evt) => {
    if (typeof evt.preventDefault === "function") evt.preventDefault();
    view.zoomAt(canvasCoords(evt), (evt.deltaY || 0) < 0 ? 1.12 : 1 / 1.12);
    redraw();
  };

  async function commitAndPrompt() {
    const serial = promptSerial;
    await commitPolygonOrChain();
    if (promptSerial === serial) showPrompt();
    else drafting.setHint(toolHint(activeTool, gestureCount()));
    redraw();
  }

  // Enter, Space, right-click: a multi-point shape in progress is finished (or refused by name
  // while it has too few points); otherwise the tool ends and Select is active again.
  async function finish() {
    if (readOnly || activeTool === "select") return;
    const n = gestureCount(), need = minPoints(activeTool);
    if (!isMultiPoint(activeTool) || n === 0) { setTool("select"); return; }
    if (n < need) {
      say(`${toolName(activeTool)}: needs at least ${need} ${activeTool === "hoop" ? "bars" : "points"}, ${n} so far · Esc cancels`);
      return;
    }
    await commitAndPrompt();
  }

  // Esc: the tool and any shape in progress are dropped (Select is active); a second Esc clears
  // the selection.
  function cancel() {
    pendingThickness = false;
    if (activeTool !== "select" || gestureCount() > 0) { setTool("select"); return; }
    v2?.select(null);
    selectedIds.clear();
    showPrompt();
    redraw();
  }

  function deleteSelection() {
    const ids = v2 ? v2.deletionIds() : Array.from(selectedIds);
    if (ids.length) { v2?.select(null); selectedIds.clear(); void applyOp({ op: "Delete", entity_ids: ids }); }
  }

  function typeIntoCommandLine(ch) {
    cmdInput.value = String(cmdInput.value ?? "") + ch;
    if (typeof cmdInput.focus === "function") cmdInput.focus();
    if (typeof cmdInput.setSelectionRange === "function") cmdInput.setSelectionRange(cmdInput.value.length, cmdInput.value.length);
  }

  // A submitted command line (`drafting.js::readCommand`).
  function submit(raw) {
    const last = gesturePts[gesturePts.length - 1] || null;
    const ortho = params.ortho && takesOrtho(activeTool, gesturePts.length);
    const act = readCommand(raw, { pendingThickness, last, cursor: snapState?.point ?? null, ortho, thickness_mm: params.thickness_mm });
    pendingThickness = act.kind === "ask-thickness";
    if (act.kind === "thickness") { params.thickness_mm = act.thickness_mm; say(`Thickness = ${act.thickness_mm} mm`); redraw(); }
    else if (act.kind === "point") void handlePointInput(act.point, null, true);
    else if (act.kind === "close") void commitAndPrompt();
    else if (act.kind === "undo") void undo();
    else say(act.message);
  }

  const keyCtx = {
    cmdInput, stepInput: drafting.stepInput, readOnly, cancel, deleteSelection, typeIntoCommandLine, submit,
    undo: () => void undo(), redo: () => void redo(), finish: () => void finish(),
    toggle: (key) => setParam(key, !params[key]),
  };
  const onKeyDown = (evt) => { if (!disposed) routeKey(evt, keyCtx); };
  const onCmdKeyDown = (evt) => { if (!disposed) commandKey(evt, keyCtx); };

  canvas.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("mousedown", onMouseDown);
  canvas.addEventListener("mouseup", onMouseUp);
  canvas.addEventListener("wheel", onWheel);
  canvas.addEventListener("contextmenu", onContextMenu);
  cmdInput.addEventListener("keydown", onCmdKeyDown);
  if (typeof container.addEventListener === "function") container.addEventListener("keydown", onKeyDown);

  setTool("select");
  if (opts.initialDraft && typeof opts.transport === "function") {
    void loadDraft(opts.initialDraft);
  } else {
    const initEpoch = opEpoch;
    const first = transport({ action: "scene" });
    void (version === 2 ? first.then((res) => withDraft(res, landedSeq)) : first).then((res) => {
      if (opEpoch === initEpoch && !disposed && res && res.ok) syncResponse(res, false);
    });
  }

  return {
    loadDraft, load: loadDraft, loadSeed,
    getDraft: () => currentDraft, getScene: () => scene,
    applyOp, undo, redo, sync, setTool, setParam, fitView, resize,
    setOverlay: (value) => overlay.set(value), getOverlayState: () => overlay.state(),
    setGlyphs(value) {
      const out = parseGlyphs(value);
      glyphs = out.ok ? out.glyphs : { centroid_mm: null };
      redraw();
      return out.ok ? { ok: true, status: 200, ...glyphs } : out;
    },
    dispose() {
      disposed = true;
      canvas.removeEventListener("mousemove", onMouseMove);
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("mouseup", onMouseUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("contextmenu", onContextMenu);
      cmdInput.removeEventListener("keydown", onCmdKeyDown);
      if (typeof container.removeEventListener === "function") container.removeEventListener("keydown", onKeyDown);
      if (typeof root.remove === "function") root.remove();
    },
  };
}

export const APECADSection = { API_VERSION, MAX_OVERLAY_PRIMITIVES, create, httpTransport, mockTransport, parseOverlay };
if (typeof globalThis !== "undefined") globalThis.APECADSection = APECADSection;
