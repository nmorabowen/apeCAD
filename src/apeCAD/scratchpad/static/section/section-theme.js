// The section client's colour roles as CSS custom properties (client API 5, feature "theme";
// ADR 0043, Proposed (prototype); ADR 0031 §1.1 roles, ADR 0038 gates). Every `PALETTE` key is
// `--apecad-<kebab key>` and every overlay role `--<role>` is `--apecad-<role>`. The client reads
// them off its container at `create` and at `setTheme(null)`; a role the page does not define
// falls back to `PALETTE` / `OVERLAY_TOKENS`, so with none defined the pixels are API 4's.
// `setTheme(tokens)` sets roles by name over what the page defines. No colour value lives here:
// the paper and dark tables are `canvas2d.js`'s. No module-scope DOM access.

import { OVERLAY_TOKENS, PALETTE } from "./canvas2d.js";

const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

// role name -> where it lands: {palette: key} or {overlay: "--role"}.
export const THEME_ROLES = Object.freeze(Object.fromEntries([
  ...Object.keys(PALETTE).map((key) => [`--apecad-${kebab(key)}`, Object.freeze({ palette: key })]),
  ...Object.keys(OVERLAY_TOKENS).map((role) => [`--apecad-${role.slice(2)}`, Object.freeze({ overlay: role })]),
]));

// The role table of a palette and overlay table (the dark one, for a host's stylesheet).
export function themeTokens(palette, overlay) {
  const out = {};
  for (const [name, at] of Object.entries(THEME_ROLES)) out[name] = at.palette ? palette[at.palette] : overlay[at.overlay];
  return out;
}

const show = (value) => {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};

// `theme` (create) and `setTheme(tokens)`: role -> CSS colour string; unknown roles and
// non-string values are refused by name.
export function checkTheme(value, where = "theme") {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`APECADSection: ${where} ${show(value)} is not an object of --apecad-* roles`);
  const out = {};
  for (const [name, v] of Object.entries(value)) {
    if (!Object.hasOwn(THEME_ROLES, name)) throw new Error(`APECADSection: unknown ${where} role "${name}"; the roles are --apecad-<palette key> and --apecad-<overlay role>`);
    if (typeof v !== "string" || v.trim() === "") throw new Error(`APECADSection: ${where} role ${name} must be a CSS colour string, not ${show(v)}`);
    out[name] = v.trim();
  }
  return out;
}

// What the page defines for each role on `node` (inherited from any ancestor), or {} where the
// page has no computed style (Node, a mock container).
export function readCssTheme(node) {
  const view = node?.ownerDocument?.defaultView ?? (typeof globalThis.getComputedStyle === "function" ? globalThis : null);
  if (!view || typeof view.getComputedStyle !== "function" || !node || typeof node !== "object") return {};
  let style;
  try { style = view.getComputedStyle(node); } catch { return {}; }
  const out = {};
  for (const name of Object.keys(THEME_ROLES)) {
    const v = String(style?.getPropertyValue?.(name) ?? "").trim();
    if (v) out[name] = v;
  }
  return out;
}

// The palette and overlay tables the canvas paints with: PALETTE / OVERLAY_TOKENS, then the
// page's roles, then the host's `setTheme` roles.
export function resolveTheme(fromCss = {}, fromHost = {}) {
  const palette = { ...PALETTE }, overlay = { ...OVERLAY_TOKENS };
  for (const roles of [fromCss, fromHost]) {
    for (const [name, value] of Object.entries(roles)) {
      const at = THEME_ROLES[name];
      if (!at) continue;
      if (at.palette) palette[at.palette] = value;
      else overlay[at.overlay] = value;
    }
  }
  return { palette: Object.freeze(palette), overlay: Object.freeze(overlay) };
}
