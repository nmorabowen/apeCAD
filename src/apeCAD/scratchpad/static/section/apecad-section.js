// Embeddable 2-D Canvas section & rebar client (ADR 0026, stages C7 & C9; overlay ADR 0041;
// v2 editing C5-S4, `tools-v2.js`; client API 5 features "engine" and "theme", ADR 0043,
// Proposed (prototype): `emitter.js`, `embed-options.js`, `session.js`, `section-theme.js`).
// Zero CDN URLs, no innerHTML, no module-scope DOM access.

import { createLayers } from "./annotate-layer.js";
import { createViewport, hitTestSection, OVERLAY_TOKENS_DARK, PALETTE_DARK, renderSectionCanvas } from "./canvas2d.js";
import { chromeOptions, commandPlaceholder, createShell, el, fillPanels, getDoc, mountShell } from "./dom-kit.js";
import {
  checkDraftingParam, commandKey, createDraftingBar, cursorPoint, DRAFTING_DEFAULTS, ghostFor, isMultiPoint,
  minPoints, readCommand, routeKey, takesOrtho, toolHint, toolName, toolPrompt,
} from "./drafting.js";
import { createEmitter, EVENTS } from "./emitter.js";
import { API_FEATURES, confirmOption, DRAFTING_KEYS, draftingPatch, keysOption, LENGTH_UNITS, lengthText, lengthUnitOption } from "./embed-options.js";
import { createGestures } from "./gestures.js";
import { paintCentroid, parseGlyphs } from "./glyphs.js";
import { parseInput, snapPoint2D } from "./input-parse.js";
import { OSNAP_MODES } from "./osnap.js";
import { paintOsnap } from "./osnap-paint.js";
import { AID_F_KEYS, aidsPatch, createOsnap } from "./osnap-session.js";
import { createOverlayController, MAX_OVERLAY_PRIMITIVES, parseOverlay } from "./overlay.js";
import { checkTheme, readCssTheme, resolveTheme, THEME_ROLES, themeTokens } from "./section-theme.js";
import { applyViewPatch, checkOps, commandList, knownCommand, promptPayload, readInput, TOOLS_V1, viewOf } from "./session.js";
import { createSelectFeature, selectionOption } from "./select-feature.js";
import { createV2Tools, editVersion, followWithDraft, refusalText, TOOLS_V2 } from "./tools-v2.js";
import { buildDraftFromScene, httpTransport, mockTransport, normalizeScene, v1DraftOrNull } from "./transport.js";

export const API_VERSION = 5; // 3 {version: 2} editing (C5-S4); 4 sync, chrome, setGlyphs (C8a); 5 API_FEATURES (ADR 0043)
export { API_FEATURES, EVENTS, httpTransport, LENGTH_UNITS, MAX_OVERLAY_PRIMITIVES, mockTransport, OSNAP_MODES, parseInput, parseOverlay, snapPoint2D, THEME_ROLES };
// The dark roles, as a host's stylesheet would set them (`section.css` ships them too).
export const DARK_THEME = Object.freeze(themeTokens(PALETTE_DARK, OVERLAY_TOKENS_DARK));
const ONE_SHAPE = new Set(["rect", "circle"]); // with feature "modify", one shape ends the command
const READ_ONLY = Object.freeze({ ok: false, status: 422, error: Object.freeze({ code: "READ_ONLY", message: "Editor is read-only" }) });

export function create(container, opts = {}) {
  if (!container || typeof container !== "object") {
    throw new Error("APECADSection.create requires a container element");
  }
  const version = editVersion(opts.version);
  if (version === 2 && typeof opts.transport !== "function") {
    throw new Error("APECADSection.create: version 2 needs a transport; mockTransport is v1 only");
  }
  const chrome = chromeOptions(opts.chrome);
  const keys = keysOption(opts.keys), confirm = confirmOption(opts.confirm);
  let unit = lengthUnitOption(opts.lengthUnit); // API 5 `setLengthUnit` changes it; the document stays mm
  const hostKeys = keys === "host", selecting = selectionOption(opts.selection); // ADR 0043 Errata 2
  let hostTheme = checkTheme(opts.theme);
  const doc = getDoc(container);
  const readOnly = Boolean(opts.readOnly);
  const onChange = typeof opts.onChange === "function" ? opts.onChange : null;
  const transport = typeof opts.transport === "function" ? opts.transport : mockTransport(opts.initialDraft || null);
  const grouped = () => Number(transport.transportVersion) >= 2; // v2: one apply of `ops` is one transaction
  const events = createEmitter();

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
  let theme = resolveTheme(), viewShown = "";

  const params = {
    b_mm: 400, h_mm: 600, thickness_mm: 250, cover_mm: 25, tie_diameter_mm: 10, bar_diameter_mm: 16,
    material: "concrete", designation: "Ø16", hoop_designation: "Ø10", spacing_mm: 150, count: 4,
    hooks: "135", crosstie_hooks: "135-135", ...DRAFTING_DEFAULTS,
    ...(opts.params || {}), ...draftingPatch(opts.drafting),
  };
  for (const [key, value] of Object.entries(params)) checkDraftingParam(key, value);
  const createAids = aidsPatch(opts.drafting);

  if (!hostKeys && (container.tabIndex === undefined || container.tabIndex < 0)) container.tabIndex = 0;

  const home = hostKeys ? null : container; // with keys "host" nothing here takes the focus
  const shell = createShell({
    doc, chrome, unit, readOnly, home, tools: version === 2 ? TOOLS_V2 : TOOLS_V1,
    on: { tool: (id) => setTool(id), undo: () => { void undo(); }, redo: () => { void redo(); }, explode: version === 2 ? () => { void explode(); } : null, fit: () => fitView() },
  });
  const { root, canvas, propsBox, warnBox, overlayBox, promptLabel, cmdInput, statusLabel, toolButtons } = shell;
  const say = (text) => { promptSerial += 1; promptLabel.textContent = text; };
  // A message a step posted (a refusal, a value set): shown in the prompt, and the `message` event.
  const tell = (shown, level = "info", code = null, text = shown) => { say(shown); events.emit("message", { level, text, code }); };
  const refused = (res) => tell(refusalText(res), "error", res?.error?.code ?? null, res?.error?.message || "the operation was refused");
  const drafting = createDraftingBar({ doc, el, params, setParam, say: (t) => tell(t, "error", "INVALID_GRID_STEP"), readOnly, home, unit });
  mountShell(shell, chrome, drafting.node, container);
  theme = resolveTheme(readCssTheme(root), hostTheme); // the page's --apecad-* roles, then the host's

  const view = createViewport(canvas);
  const layers = createLayers(() => scene); // feature "annotations": the Construction layer shown or hidden
  const osnap = createOsnap({ view, scene: () => layers.shown(), params, tool: () => activeTool, pts: () => gesturePts, get unit() { return unit; }, tell: (...a) => tell(...a), tracked: () => { followCursor(); redraw(); }, barR: () => feature?.barR() ?? null, noFrom: () => feature?.freePoint() ?? false });
  osnap.set(createAids, params, params.ortho === true && opts.drafting?.ortho === true);
  const v2 = version === 2 ? createV2Tools({
    getScene: () => scene, params, selectedIds, applyOp: (op) => commit([op]),
    gesture: () => gesturePts,
    clearGesture: () => { gesturePts = []; ghostState = null; },
    prompt: (t) => tell(t, t.startsWith("Refused") ? "error" : "info"),
    hitAt: (pt) => hitTestSection(view.worldToScreen(pt), view, scene),
  }) : null;
  const overlay = createOverlayController({
    doc, el, box: overlayBox, getRevision: () => docRevision, onChange: () => redraw(), getTheme: () => theme,
  });
  const gestures = createGestures({
    v2, params, selectedIds, tool: () => activeTool, scene: () => scene, snap: () => snapState,
    pts: () => gesturePts, barIds: () => gestureBarIds, redraw: () => redraw(),
    clearPts: () => { gesturePts = []; ghostState = null; }, clearBars: () => { gestureBarIds = []; },
    commit: (op) => commit([op]), commitOps: (ops) => commit(ops), tell: (...a) => tell(...a), byPoints: () => Boolean(feature) && grouped(),
  });
  // Features "selection", "grips", "modify" (ADR 0043 Errata 2): on with `selection: true` only.
  const feature = selecting ? createSelectFeature({
    scene: () => layers.shown(), view, get unit() { return unit; }, params, selectedIds, emit: (t, p) => events.emit(t, p), tell: (...a) => tell(...a), confirm, snap: () => snapState,
    commit: (ops, label) => (grouped() ? applyOps(ops, { label }) : applyOp(ops.length === 1 ? ops[0] : ops)),
    begin: (tool) => switchTool(tool, "cancelled"), end: (ended) => switchTool("select", ended), tool: () => activeTool,
    pts: () => gesturePts, idle: () => activeTool === "select" && gestureCount() === 0 && !readOnly && !osnap.asking(), // a host's getPoint takes the click
  }) : null;

  const updateStatusAndProps = () => fillPanels({ doc, scene, draft: currentDraft, selectedIds, activeTool, params, v2, statusLabel, warnBox, propsBox });

  function redraw() {
    if (disposed) return;
    const centroid = glyphs.centroid_mm, pal = theme.palette;
    renderSectionCanvas(canvas, view, {
      scene, selectedIds, snap: osnap.active() ? null : snapState, ghost: ghostState, gridOn: params.gridOn, gridStepMm: params.gridStepMm, palette: pal,
      drawOverlay: overlay.active ? (ctx, v) => overlay.paint(ctx, v, "field") : null,
      drawMarkers: overlay.active ? (ctx, v) => overlay.paint(ctx, v, "markers") : null, // over the ink (C8b)
      drawGlyphs: centroid ? (ctx, v) => paintCentroid(ctx, v, centroid, pal) : null, // over the section ink (C8b)
    });
    if (canvas.getContext) layers.paint(canvas.getContext("2d"), view, { palette: pal, unit, preview: feature?.annPreview(snapState?.point ?? null) ?? null });
    if (feature && canvas.getContext) feature.paint(canvas.getContext("2d"), { palette: pal, sp: cursorSp, cursor: snapState?.point ?? null });
    if (osnap.active() && canvas.getContext) paintOsnap(canvas.getContext("2d"), view, { state: snapState, acquired: osnap.acquired(), sp: cursorSp, tip: osnap.tip(snapState), palette: pal });
    updateStatusAndProps();
    overlay.refresh();
    const shown = `${view.scale},${view.panX},${view.panY},${view.width},${view.height}`;
    if (shown !== viewShown) { viewShown = shown; events.emit("view", viewOf(view)); }
  }

  function syncResponse(res, emitChange, edits = emitChange) {
    if (!res || !res.ok) {
      if (version === 2) refused(res);
      else tell(res?.error?.message || "Operation refused", "error", res?.error?.code ?? null);
      return res;
    }
    // API 4: the revision is monotonic. An older reply (a late apply, a late sync) is not painted
    // and leaves the draft alone, so the screen and getDraft() never come from different replies.
    if (!Number.isInteger(res.revision)) docRevision += edits ? 1 : 0;
    else if (res.revision < docRevision) return { ...res, stale: true };
    else docRevision = res.revision;
    const before = scene;
    if (res.scene) scene = normalizeScene(res.scene);
    if (feature && res.scene) feature.sceneChanged(before);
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
    if (out?.draft_refusal && !out.stale) refused({ error: out.draft_refusal });
    return out;
  }

  // The `transaction` event: a change the client made landed (apply, undo or redo).
  const emitLanded = (kind, res, extra = {}) => {
    if (res?.ok && !res.stale) events.emit("transaction", { kind, revision: docRevision, label: null, ops: [], created_ids: [], ...extra });
  };

  async function applyOp(opOrOps) {
    if (readOnly) return { ...READ_ONLY };
    opEpoch += 1;
    const list = Array.isArray(opOrOps) ? opOrOps : [opOrOps];
    let lastOk = null, landed = landedSeq;
    const done = [], ids = [];
    const show = async (res) => {
      const out = syncChange(version === 2 ? await withDraft(res, landed) : res, true);
      emitLanded("apply", out, { ops: done.slice(), created_ids: ids.slice() });
      return out;
    };
    for (const op of list) {
      let res;
      try {
        res = await transport({ action: "apply", op });
      } catch (err) {
        if (lastOk) await show(lastOk); // the ops that landed still show, then it throws
        throw err;
      }
      if (!res || !res.ok) {
        // The ops before the refused one are applied: show them (and move the revision) first.
        if (lastOk) await show(lastOk);
        return syncResponse(res, false);
      }
      lastOk = res;
      landed = landing(res);
      done.push(op);
      ids.push(res.created_id ?? null);
    }
    return show(lastOk);
  }

  // API 5: `ops` as ONE transaction (transport v2: one `apply`, one log transaction, one undo
  // step). A transport that does not say `transportVersion: 2` gets them op by op, as API 4.
  async function applyOps(ops, opts = {}) {
    if (readOnly) return { ...READ_ONLY };
    const bad = checkOps(ops, opts);
    if (bad) return { ok: false, status: 422, error: { code: "INVALID_ARGUMENT", message: bad } };
    if (!grouped()) return { ...(await applyOp(ops.slice())), transaction: false };
    const label = typeof opts?.label === "string" && opts.label ? opts.label : null;
    opEpoch += 1;
    const raw = await transport({ transport_version: 2, action: "apply", ops: ops.slice(), ...(label ? { label } : {}) });
    const seq = landing(raw), res = version === 2 ? await withDraft(raw, seq) : raw;
    const out = syncChange(res, Boolean(res && res.ok));
    if (raw?.ok) emitLanded("apply", out, { ops: ops.slice(), created_ids: raw.created_ids ?? [], label });
    return out;
  }
  // A tool's commit: one transaction named after the tool where the transport takes them.
  const commit = (ops) => (grouped() ? applyOps(ops, { label: toolName(activeTool) }) : applyOp(ops.length === 1 ? ops[0] : ops));

  async function undo() {
    if (readOnly) return { ...READ_ONLY };
    if (gesturePts.length > 0) {
      gesturePts.pop();
      updateGhost(gesturePts[gesturePts.length - 1] || null);
      showPrompt();
      redraw();
      return { ok: true, status: 200, gesture_undo: true };
    }
    return step("undo");
  }
  async function redo() {
    if (readOnly) return { ...READ_ONLY };
    return step("redo");
  }
  async function step(action) {
    opEpoch += 1;
    const raw = await transport({ action });
    const seq = landing(raw), res = version === 2 ? await withDraft(raw, seq) : raw;
    const out = syncChange(res, Boolean(res && res.ok));
    emitLanded(action, out);
    return out;
  }

  async function loadVia(action, payload) { // `load` or `seed`: an edit that fits the view
    opEpoch += 1;
    const raw = await transport({ action, payload });
    const seq = landing(raw), out = syncChange(version === 2 ? await withDraft(raw, seq) : raw, false, true);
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

  // The tool, and its `command` events: the one ending (finished or cancelled), the one starting.
  function switchTool(name, ended) {
    if (readOnly && name !== "select") return;
    const prev = activeTool;
    activeTool = name || "select";
    gesturePts = [];
    gestureBarIds = [];
    ghostState = null;
    v2?.reset();
    osnap.reset();
    pendingThickness = false;
    feature?.switched(activeTool);
    for (const [id, btn] of toolButtons.entries()) btn.classList.toggle("active", id === activeTool);
    if (prev !== activeTool && prev !== "select") events.emit("command", { name: prev, title: toolName(prev), phase: "end", ended });
    if (prev !== activeTool && activeTool !== "select") events.emit("command", { name: activeTool, title: toolName(activeTool), phase: "start", ended: null });
    showPrompt();
    redraw();
  }
  const setTool = (name) => switchTool(name, "cancelled");

  // #438: the step prompt (a refusal stays until the next step), and the finish/cancel hint.
  const gestureCount = () => (activeTool === "hoop" || activeTool === "crosstie" ? gestureBarIds.length : gesturePts.length);
  const own = () => (feature?.owns(activeTool) ? feature.prompt() : null);
  const emitPrompt = (text = null, expects = null) => events.emit("prompt", promptPayload({ tool: activeTool, count: gestureCount(), params, unit, text, pts: gesturePts, expects, own: own(), modify: Boolean(feature) }));
  function showPrompt() {
    say(own()?.text ?? toolPrompt(activeTool, gestureCount(), params, unit));
    drafting.setHint(toolHint(activeTool, gestureCount()));
    followCursor();
    emitPrompt();
  }

  // #438 review: the readout, the ghost and the typed-distance direction follow a param or a
  // gesture change at the last cursor position, not only the next mouse move.
  function followCursor() {
    if (!cursorSp || panDrag) return;
    snapState = pointAt(cursorSp);
    drafting.setReadout(snapState.point);
    updateGhost(snapState.point);
    const snap = snapState.snapped && snapState.kind !== "grid" ? { mode: snapState.kind, id: snapState.id ?? null } : null;
    const out = osnap.active() ? osnap.payload(snapState) : { world: snapState.point.slice(), snap };
    events.emit("cursor", feature ? { ...out, pick: feature.pick() } : out); // `pick`: feature "selection"
  }

  const getDrafting = () => osnap.drafting(Object.fromEntries(DRAFTING_KEYS.map((k) => [k, params[k]])));
  function setParam(key, value) {
    checkDraftingParam(key, value);
    params[key] = value;
    drafting.refresh();
    followCursor();
    redraw();
    if (DRAFTING_KEYS.includes(key)) events.emit("drafting", getDrafting());
  }
  function setDrafting(patch) {
    const base = draftingPatch(patch, "setDrafting"), aids = aidsPatch(patch, "setDrafting");
    Object.assign(params, base);
    osnap.set(aids, params, base.ortho);
    drafting.refresh();
    followCursor();
    redraw();
    events.emit("drafting", getDrafting());
    return getDrafting();
  }
  function fitView() { view.fit(scene); redraw(); }
  function resize() { view.resize(); redraw(); }

  function updateGhost(cursorWorld) {
    if (!cursorWorld) { ghostState = null; return; }
    const v2Ghost = gestures.ghost(activeTool, cursorWorld) ?? v2?.ghost(activeTool, cursorWorld);
    ghostState = v2Ghost !== undefined ? v2Ghost : ghostFor(activeTool, gesturePts, cursorWorld, params);
  }

  // A point, then the next step's prompt; a message the step posted (a refusal) stays instead.
  async function handlePointInput(pt, hit = null, typed = false) {
    if (readOnly) return;
    osnap.taken(); // a one-shot override is used up
    const serial = promptSerial, landed = landedSeq;
    if (!(feature && (await feature.point(pt)))) await gestures.pointInput(pt, hit, typed);
    if (feature && ONE_SHAPE.has(activeTool) && landedSeq !== landed) { switchTool("select", "finished"); return; } // AutoCAD's RECTANG and CIRCLE end after one
    if (promptSerial === serial) showPrompt();
    else { drafting.setHint(toolHint(activeTool, gestureCount())); followCursor(); emitPrompt(); }
    redraw();
  }

  function canvasCoords(evt) {
    const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0 };
    return [(evt.clientX ?? evt.offsetX ?? 0) - rect.left, (evt.clientY ?? evt.offsetY ?? 0) - rect.top];
  }

  const pointAt = (sp) => (osnap.active() ? osnap.resolve(sp) : cursorPoint({ sp, view, scene, params, tool: activeTool, pts: gesturePts }));

  const onMouseMove = (evt) => {
    const sp = canvasCoords(evt);
    if (panDrag) { view.panBy(sp[0] - panDrag[0], sp[1] - panDrag[1]); panDrag = sp; redraw(); return; }
    cursorSp = sp;
    feature?.move(sp);
    followCursor();
    redraw();
  };
  // Off the canvas: the `cursor` event says so; the ghost keeps following the last position (#438).
  const onMouseLeave = () => { events.emit("cursor", osnap.active() ? osnap.payload(null) : { world: null, snap: null }); };

  const onMouseDown = (evt) => {
    if (evt.button === 1 || (evt.button === 0 && evt.altKey)) { panDrag = canvasCoords(evt); return; }
    if (evt.button !== 0) return;
    // The second press of a double-click finishes a multi-point tool; the first placed the point.
    if ((evt.detail ?? 1) >= 2 && isMultiPoint(activeTool)) { if (gestureCount() > 0) void finish(); return; }
    const sp = (cursorSp = canvasCoords(evt));
    if (feature?.down(sp, evt)) { if (activeTool === "stretch") showPrompt(); redraw(); return; } // a pick, a box or a grip
    snapState = pointAt(sp);
    if (snapState.closes) { void finish(); return; }
    if (osnap.active() && osnap.click(snapState)) { redraw(); return; } // a refusal, or a host's getPoint
    void handlePointInput(snapState.point, hitTestSection(sp, view, scene));
  };

  // Right-click finishes, like Enter; no browser menu on the canvas. Idle, it is the host's
  // `contextmenu` event. With keys "host", a right-click whose default the host already
  // prevented (it finished its command line) is the host's alone.
  const onContextMenu = (evt) => {
    if (hostKeys && evt.defaultPrevented) return;
    if (typeof evt.preventDefault === "function") evt.preventDefault();
    if (activeTool === "select" && gestureCount() === 0) {
      const sp = canvasCoords(evt), grip = feature ? { grip: feature.context(sp) } : {}, hit = hitTestSection(sp, view, scene);
      events.emit("contextmenu", { x: evt.clientX ?? 0, y: evt.clientY ?? 0, world: view.screenToWorld(sp), hit: hit && hit.id != null ? { id: hit.id, kind: hit.kind } : null, ...grip });
      if (feature) { redraw(); return; } // nothing to finish: Select stays
    }
    void finish();
  };

  const onMouseUp = (evt) => {
    panDrag = null;
    if (feature?.pressing()) { const sp = canvasCoords(evt); snapState = pointAt(sp); feature.up(sp, snapState.point); followCursor(); redraw(); }
  };
  const onWheel = (evt) => {
    if (typeof evt.preventDefault === "function") evt.preventDefault();
    view.zoomAt(canvasCoords(evt), (evt.deltaY || 0) < 0 ? 1.12 : 1 / 1.12);
    redraw();
  };

  async function commitAndPrompt() {
    const serial = promptSerial;
    await gestures.commit(activeTool);
    if (promptSerial === serial) showPrompt();
    else { drafting.setHint(toolHint(activeTool, gestureCount())); emitPrompt(); }
    redraw();
  }

  // Enter, Space, right-click: a multi-point shape in progress is finished (or refused by name
  // while it has too few points); otherwise the tool ends and Select is active again.
  async function finish() {
    if (readOnly || activeTool === "select") return;
    if (feature?.owns(activeTool) && (await feature.finish())) { if (activeTool !== "select") showPrompt(); redraw(); return; }
    const n = gestureCount(), need = minPoints(activeTool);
    if (!isMultiPoint(activeTool) || n === 0) { switchTool("select", "finished"); return; }
    if (n < need) {
      tell(`${toolName(activeTool)}: needs at least ${need} ${activeTool === "hoop" ? "bars" : "points"}, ${n} so far · Esc cancels`, "error", "TOO_FEW_POINTS");
      return;
    }
    await commitAndPrompt();
  }

  // Esc: the tool and any shape in progress are dropped (Select is active); a second Esc clears
  // the selection.
  function cancel() {
    if (osnap.cancelPoint()) { followCursor(); redraw(); return; } // a host's getPoint goes first
    pendingThickness = false;
    if (activeTool !== "select" || gestureCount() > 0) { switchTool("select", "cancelled"); return; }
    v2?.select(null);
    selectedIds.clear();
    feature?.clear();
    showPrompt();
    redraw();
  }

  function deleteSelection() {
    if (feature) { void feature.erase().then(() => redraw()); return; }
    const ids = v2 ? v2.deletionIds() : Array.from(selectedIds);
    if (ids.length) { v2?.select(null); selectedIds.clear(); void commit([{ op: "Delete", entity_ids: ids }]); }
  }

  // v2: Explode the selected template; a host's `confirm` is asked first (EXPLODE_TEMPLATE).
  async function explode() {
    if (!v2) return null;
    if (confirm && !(await confirm({ code: "EXPLODE_TEMPLATE", title: "Explode the template?", message: "Its parts become separate objects; its parameters are no longer kept.", danger: false }))) return null;
    return v2.explode();
  }

  function typeIntoCommandLine(ch) {
    cmdInput.value = String(cmdInput.value ?? "") + ch;
    if (typeof cmdInput.focus === "function") cmdInput.focus();
    if (typeof cmdInput.setSelectionRange === "function") cmdInput.setSelectionRange(cmdInput.value.length, cmdInput.value.length);
  }

  // A submitted command line (`drafting.js::readCommand`), or API 5's `input(text)`.
  async function submit(raw) {
    if (feature && (await feature.typed(raw))) { if (activeTool !== "select") showPrompt(); redraw(); return; }
    const last = gesturePts[gesturePts.length - 1] || null;
    const aid = osnap.active() && !pendingThickness ? osnap.typed(raw, last) : null; // an override, a tracked distance, a getPoint
    if (aid) { followCursor(); redraw(); return aid.point ? handlePointInput(aid.point, null, true) : Promise.resolve(); }
    const ortho = params.ortho && takesOrtho(activeTool, gesturePts.length);
    const act = readCommand(raw, { pendingThickness, last, cursor: snapState?.point ?? null, ortho, thickness_mm: params.thickness_mm, unit });
    pendingThickness = act.kind === "ask-thickness";
    if (act.kind === "thickness") {
      params.thickness_mm = act.thickness_mm;
      tell(`Thickness = ${unit === "mm" ? act.thickness_mm : lengthText(act.thickness_mm, unit)} ${unit}`, "info", "THICKNESS");
      redraw();
      return Promise.resolve();
    }
    if (act.kind === "point") return handlePointInput(act.point, null, true);
    if (act.kind === "close") return commitAndPrompt();
    if (act.kind === "undo") return undo();
    if (act.kind === "ask-thickness") { say(act.message); emitPrompt(act.message, "length"); return Promise.resolve(); }
    tell(act.message, "error", "UNREADABLE_INPUT");
    return Promise.resolve();
  }

  // API 5: `input(text)`, `{point: [x, y]}` (mm) or `{option: key}` (`session.js::readInput`).
  const input = (value) => (readOnly || disposed ? Promise.resolve({ ...READ_ONLY }) : readInput(value, { finish, submit, point: (pt) => (osnap.given(pt) ? null : handlePointInput(pt, null, true)) }));

  function setTheme(tokens) {
    hostTheme = tokens === null ? {} : checkTheme(tokens, "setTheme");
    theme = resolveTheme(readCssTheme(root), hostTheme);
    redraw();
    return themeTokens(theme.palette, theme.overlay);
  }

  const keyCtx = {
    cmdInput, stepInput: drafting.stepInput, readOnly, cancel, deleteSelection, typeIntoCommandLine, submit,
    undo: () => void undo(), redo: () => void redo(), finish: () => void finish(),
    toggle: (key) => setParam(key, !params[key]),
    aidKey: (key) => osnap.on() && Object.hasOwn(AID_F_KEYS, key) && Boolean(setDrafting(osnap.toggled(AID_F_KEYS[key]))),
    ...(feature ? { cycle: () => cycle(), selectAll: () => { feature.selectAll(); redraw(); } } : {}),
  };
  function cycle() { const ok = feature?.cycle() ?? false; if (ok) { followCursor(); redraw(); } return ok; }
  const onKeyDown = (evt) => { if (!disposed) routeKey(evt, keyCtx); };
  const onCmdKeyDown = (evt) => { if (!disposed) commandKey(evt, keyCtx); };

  const canvasListeners = [["mousemove", onMouseMove], ["mouseleave", onMouseLeave], ["mousedown", onMouseDown], ["mouseup", onMouseUp], ["wheel", onWheel], ["contextmenu", onContextMenu]];
  for (const [type, fn] of canvasListeners) canvas.addEventListener(type, fn);
  cmdInput.addEventListener("keydown", onCmdKeyDown);
  const listenKeys = !hostKeys && typeof container.addEventListener === "function";
  if (listenKeys) container.addEventListener("keydown", onKeyDown);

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
    // API 5 ("engine", "theme"; ADR 0043, Proposed (prototype)).
    on: (type, fn) => events.on(type, fn),
    commands: () => commandList(version, Boolean(feature)), getParam: (key) => params[key],
    command(name) {
      if (typeof name !== "string" || !knownCommand(version, name, Boolean(feature)) || (readOnly && name !== "select")) return false;
      const placed = feature && (name === "hoop" || name === "crosstie") ? feature.nounVerb(name) : null; // HP with 3+ bars selected, CT with 2
      switchTool(name, "cancelled");
      if (placed) void placed.then(() => { if (activeTool === name) switchTool("select", "finished"); }); // its command ends when it lands
      return true;
    },
    input, finish, cancel, applyOps,
    getView: () => viewOf(view),
    setView(patch) { applyViewPatch(view, patch); followCursor(); redraw(); return viewOf(view); },
    getDrafting, setDrafting, setTheme,
    // API 5, additive: the unit a person reads and types (prompts, readout, grid step, dimensions);
    // the document, the view and every op stay in mm. Returns the unit now in force.
    getLengthUnit: () => unit,
    setLengthUnit(next) { unit = lengthUnitOption(next, "setLengthUnit:"); cmdInput.placeholder = commandPlaceholder(unit); drafting.setUnit(unit); showPrompt(); redraw(); return unit; },
    // Feature "osnap" (ADR 0043 Errata 1): a host's one point and a one-shot override. Feature
    // "annotations" (Errata 3): the Construction layer shown or hidden (view state).
    getPoint: (o) => { const p = osnap.getPoint(o); followCursor(); redraw(); return p; },
    osnapOverride(text) { const m = osnap.setOverride(text); if (m !== undefined) { followCursor(); redraw(); } return m === undefined ? { ok: false } : { ok: true, override: m }; },
    getLayers: () => layers.get(), setLayers(patch) { const out = layers.set(patch); followCursor(); redraw(); return out; },
    getTheme: () => themeTokens(theme.palette, theme.overlay),
    // Features "selection", "grips", "modify" (ADR 0043 Errata 2), with `selection: true`.
    ...(feature ? {
      getSelection: () => feature.api.getSelection(),
      setSelection(arg) { const out = feature.api.setSelection(arg); redraw(); return out; },
      selectBy(by) { const out = feature.api.selectBy(by); redraw(); return out; },
      cycle,
      removeVertex: (grip) => feature.removeVertex(grip).then((res) => { redraw(); return res; }),
    } : {}),
    dispose() {
      disposed = true;
      osnap.dispose();
      events.clear();
      for (const [type, fn] of canvasListeners) canvas.removeEventListener(type, fn);
      cmdInput.removeEventListener("keydown", onCmdKeyDown);
      if (listenKeys) container.removeEventListener("keydown", onKeyDown);
      if (typeof root.remove === "function") root.remove();
    },
  };
}

export const APECADSection = { API_VERSION, API_FEATURES, MAX_OVERLAY_PRIMITIVES, create, httpTransport, mockTransport, parseOverlay };
if (typeof globalThis !== "undefined") globalThis.APECADSection = APECADSection;
