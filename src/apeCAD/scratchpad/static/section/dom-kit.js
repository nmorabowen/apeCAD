// DOM helpers of the 2-D section client, moved unchanged out of `apecad-section.js` (#438) to keep
// it under ADR 0023's 600 lines: a stand-in element for Node (no `document`), the container's
// document, `el(doc, tag, className, text)`, the `chrome` option's reader and the client's own
// status and props panels (`fillPanels`). No module-scope DOM access.

import { displayList, entityTitle } from "./display2d.js";

function makeMockElement(tag) {
  const listeners = new Map();
  const children = [];
  const classSet = new Set();
  const el = {
    tagName: String(tag).toUpperCase(), className: "", textContent: "", value: "",
    type: "", placeholder: "", disabled: false, tabIndex: -1,
    width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {}, dataset: {}, children,
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      toggle: (c, f) => (f === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : f ? classSet.add(c) : classSet.delete(c)),
      contains: (c) => classSet.has(c),
    },
    appendChild(child) { children.push(child); return child; },
    replaceChildren(...next) { children.length = 0; children.push(...next); },
    remove() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
    },
    dispatchEvent(evt) { for (const fn of (listeners.get(evt?.type) || []).slice()) fn(evt); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: el.clientWidth || 800, height: el.clientHeight || 600 }),
    getContext: () => ({
      save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
      arc() {}, fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, setLineDash() {},
    }),
  };
  return el;
}

export function getDoc(container) {
  if (container?.ownerDocument && typeof container.ownerDocument.createElement === "function") return container.ownerDocument;
  if (typeof globalThis.document !== "undefined" && typeof globalThis.document.createElement === "function") return globalThis.document;
  return { createElement: (tag) => makeMockElement(tag) };
}

// API 4: `chrome` hides the client's own toolbar or sidebar, so a host can embed the canvas.
// API 5 ("engine"): `prompt`, `commandLine` and `statusRow` hide the bottom row's parts too; with
// all five off the canvas fills the container (`bare`), the host drawing its own frame.
const CHROME_PARTS = ["toolbar", "sidebar", "prompt", "commandLine", "statusRow"];
export function chromeOptions(chrome) {
  if (chrome == null) return { toolbar: true, sidebar: true, prompt: true, commandLine: true, statusRow: true, bare: false };
  if (typeof chrome !== "object" || Array.isArray(chrome)) throw new Error(`APECADSection.create: chrome ${JSON.stringify(chrome)} is not supported, expected {toolbar?, sidebar?, prompt?, commandLine?, statusRow?}`);
  for (const [key, value] of Object.entries(chrome)) {
    if (!CHROME_PARTS.includes(key)) throw new Error(`APECADSection.create: unknown chrome option "${key}", expected toolbar, sidebar, prompt, commandLine or statusRow`);
    if (typeof value !== "boolean") throw new Error(`APECADSection.create: chrome.${key} must be true or false, not ${JSON.stringify(value)}`);
  }
  const out = Object.fromEntries(CHROME_PARTS.map((k) => [k, chrome[k] !== false]));
  return { ...out, bare: CHROME_PARTS.every((k) => !out[k]) };
}

// The status line, the warnings and the props panel of the client's own chrome, from the scene.
export function fillPanels({ doc, scene, draft, selectedIds, activeTool, params, v2, statusLabel, warnBox, propsBox }) {
  const nFaces = (scene.concrete_faces || []).length + (scene.section_faces || []).length;
  const nBars = (scene.bars || []).length;
  const nHoops = (scene.hoops || []).length;
  const nTies = (scene.crossties || []).length;
  const notDrawn = displayList(scene).notDrawn.map((n) => ({ code: "not-drawn", message: n.message }));
  const warns = [...(scene.warnings || draft?.warnings || []), ...notDrawn];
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

export function el(doc, tag, className = "", text = "") {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
