// What the section client draws for its selection, grips and modify commands (client API 5
// features "selection", "grips", "modify"; ADR 0043 Errata 2, Proposed (prototype)): the
// selected objects dashed and thicker (AutoCAD's highlight), the rollover of the object a click
// would take where several are under the cursor, the "1 of N" chip beside the cursor, the grips
// (squares; a hoop leg's midpoint a diamond; the hot one in the snap role), the window (solid, the
// `selected` role) or crossing box (dashed, the `crossing` role), and a command's rubber band:
// the line from its base point and the objects where they would go. Colours are the canvas's
// roles, so both themes and a host's `setTheme` apply. No DOM access: it paints on the 2-D
// context it is given.

import { boxMode, shapesOf, templateParts } from "./selection.js";

// One shape's path, its points passed through `f` (a modify command's preview) when given.
function trace(ctx, view, s, f = (p) => p) {
  const pt = (p) => view.worldToScreen(f(p));
  const ring = (r) => { r.forEach((p, i) => (i === 0 ? ctx.moveTo(...pt(p)) : ctx.lineTo(...pt(p)))); ctx.closePath(); };
  const circle = (c, r) => {
    const [x, y] = pt(c);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2);
  };
  ctx.beginPath();
  if (s.disc) circle(s.disc.centre, Math.max(3, s.disc.radius * view.scale) + (f.moved ? 0 : 4));
  else if (s.circle) circle(s.circle.centre, s.circle.radius * view.scale);
  else if (s.segment) { ctx.moveTo(...pt(s.segment[0])); ctx.lineTo(...pt(s.segment[1])); }
  else if (s.ring) ring(s.ring);
  else if (s.loops) for (const l of s.loops) (l.ring ? ring(l.ring) : circle(l.centre, l.radius * view.scale));
  else if (s.segs) for (const [a, b] of s.segs) { ctx.moveTo(...pt(a)); ctx.lineTo(...pt(b)); }
  else if (s.line) { // an infinite construction line: far enough past the canvas either way
    const k = (Math.hypot(view.width || 2000, view.height || 2000) * 4) / Math.max(view.scale, 1e-6), q = s.line.p, d = s.line.d;
    ctx.moveTo(...pt([q[0] - d[0] * k, q[1] - d[1] * k])); ctx.lineTo(...pt([q[0] + d[0] * k, q[1] + d[1] * k]));
  }
}

function dashed(ctx, colour, pal, width = 2.5) {
  ctx.strokeStyle = pal.bg; // an under-stroke so the accent reads on the rebar ink too
  ctx.lineWidth = width + 2;
  ctx.stroke();
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([7, 4]);
  ctx.stroke();
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
}

// The tooltip box beside the cursor, as `osnap-paint.js` draws its own.
export function paintChip(ctx, view, sp, text, pal) {
  ctx.font = "12px system-ui, sans-serif";
  const w = (typeof ctx.measureText === "function" ? ctx.measureText(text).width : text.length * 7) + 10;
  let x = sp[0] + 14;
  const y = sp[1] + 16;
  if (x + w > view.width - 2) x = sp[0] - 14 - w;
  ctx.fillStyle = pal.bg;
  ctx.strokeStyle = pal.selected;
  ctx.lineWidth = 1;
  ctx.fillRect(x, y, w, 19);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 18);
  ctx.fillStyle = pal.concreteEdge;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 5, y + 10);
}

// `sel`: the select session; `hot`: the grip being stretched or null; `preview`: a modify
// command's {base, to, f, refs} or null; `pick`: the cursor's pick or null; `sp`: the cursor.
export function paintSelection(ctx, view, { scene, sel, hot, preview, pick, sp, palette: pal }) {
  if (!ctx) return;
  const shapes = shapesOf(scene);
  const marked = new Set();
  for (const r of sel.refs()) {
    if (r.kind === "template") for (const q of templateParts(scene, r.id)) marked.add(`${q.kind}:${q.id}`);
    else marked.add(`${r.kind}:${r.id}`);
  }
  ctx.save();
  for (const s of shapes) {
    if (!marked.has(`${s.ref.kind}:${s.ref.id}`)) continue;
    trace(ctx, view, s);
    dashed(ctx, pal.selected, pal);
  }
  const hv = sel.hover();
  if (hv && hv.shapes.length > 1 && !hot && !preview) {
    trace(ctx, view, hv.shapes[hv.index]);
    dashed(ctx, pal.crossing, pal, 2);
  }
  if (!preview) {
    for (const g of sel.grips()) {
      const [x, y] = view.worldToScreen(g.at);
      const isHot = hot && hot.owner.id === g.owner.id && hot.what === g.what && hot.index === g.index && hot.at === g.at;
      ctx.fillStyle = isHot ? pal.snap : pal.selected;
      ctx.strokeStyle = pal.bg;
      ctx.lineWidth = 1;
      if (g.what === "hoop-mid") {
        ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x + 5, y); ctx.lineTo(x, y + 5); ctx.lineTo(x - 5, y); ctx.closePath();
        ctx.fill(); ctx.stroke();
        continue;
      }
      ctx.fillRect(x - 4, y - 4, 8, 8);
      ctx.strokeRect(x - 4.5, y - 4.5, 9, 9);
    }
  }
  const p = sel.press();
  if (p && p.box) {
    const mode = boxMode(p.start[0], p.at[0]), colour = mode === "window" ? pal.selected : pal.crossing;
    const x = Math.min(p.start[0], p.at[0]), y = Math.min(p.start[1], p.at[1]);
    const w = Math.abs(p.at[0] - p.start[0]), h = Math.abs(p.at[1] - p.start[1]);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = colour;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.2;
    if (mode === "crossing" && typeof ctx.setLineDash === "function") ctx.setLineDash([6, 4]);
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  }
  if (preview) paintPreview(ctx, view, shapes, preview, pal);
  if (pick && sp && !p && !hot && !preview) paintChip(ctx, view, sp, pick.text, pal);
  ctx.restore();
}

// A command's rubber band: base to cursor, and each moving shape through `f`.
function paintPreview(ctx, view, shapes, { base, to, f, ids }, pal) {
  ctx.strokeStyle = pal.ghost;
  ctx.lineWidth = 1.2;
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([5, 4]);
  if (base && to) {
    ctx.beginPath();
    ctx.moveTo(...view.worldToScreen(base));
    ctx.lineTo(...view.worldToScreen(to));
    ctx.stroke();
  }
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  if (!f) return;
  f.moved = true;
  ctx.lineWidth = 1.5;
  for (const s of shapes) {
    if (!ids.has(s.ref.id)) continue;
    trace(ctx, view, s, f);
    ctx.stroke();
  }
}
