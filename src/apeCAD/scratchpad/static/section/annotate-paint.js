// What the section client draws for its Construction layer (client API 5 feature
// "annotations"; ADR 0043 Errata 3, Proposed (prototype)): construction lines, dash-dot across
// the canvas, and dimensions (extension lines, the dimension line or leader with its arrows,
// the value in the client's length unit), then a command's preview, dashed. Colours are the
// canvas's roles (`legAxis` for construction lines, `originGlyph` for dimensions, the render's
// grey and annotation blue; `ghost` for a preview), so the paper and dark themes and a host's
// `setTheme` apply. No DOM access: it paints on the 2-D context it is given.

import { dimGeometry, dimsOf, dimText, dirOf, xlinesOf } from "./annotate.js";

function across(ctx, view, through, angle) {
  const d = dirOf(angle), w = view.width || 2000, h = view.height || 2000;
  const c = view.screenToWorld([w / 2, h / 2]);
  const off = Math.abs((c[0] - through[0]) * -d[1] + (c[1] - through[1]) * d[0]);
  const along = (c[0] - through[0]) * d[0] + (c[1] - through[1]) * d[1];
  const k = Math.hypot(w, h) / Math.max(view.scale, 1e-9) + off;
  const p = view.worldToScreen([through[0] + d[0] * (along - k), through[1] + d[1] * (along - k)]);
  const q = view.worldToScreen([through[0] + d[0] * (along + k), through[1] + d[1] * (along + k)]);
  ctx.moveTo(p[0], p[1]);
  ctx.lineTo(q[0], q[1]);
}

function arrow(ctx, view, tip, toward, colour) {
  const t = view.worldToScreen(tip), o = view.worldToScreen(toward);
  const n = Math.hypot(o[0] - t[0], o[1] - t[1]) || 1, ux = (o[0] - t[0]) / n, uy = (o[1] - t[1]) / n, a = 8, w = 2.4;
  ctx.beginPath();
  ctx.moveTo(t[0], t[1]);
  ctx.lineTo(t[0] + ux * a - uy * w, t[1] + uy * a + ux * w);
  ctx.lineTo(t[0] + ux * a + uy * w, t[1] + uy * a - ux * w);
  ctx.closePath();
  ctx.fillStyle = colour;
  ctx.fill();
}

export function paintDimension(ctx, view, d, colour, unit) {
  const g = dimGeometry(d), S = (p) => view.worldToScreen(p);
  ctx.beginPath();
  for (const [a, b] of g.ext) { // from 2 px off the measured point, 3 px past the dimension line
    const p = S(a), q = S(b), n = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (n <= 2) continue;
    const ux = (q[0] - p[0]) / n, uy = (q[1] - p[1]) / n;
    ctx.moveTo(p[0] + ux * 2, p[1] + uy * 2);
    ctx.lineTo(q[0] + ux * 3, q[1] + uy * 3);
  }
  for (const seg of [g.line, ...(g.leader ? [g.leader] : [])]) { const p = S(seg[0]), q = S(seg[1]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
  ctx.strokeStyle = colour;
  ctx.stroke();
  for (const [tip, toward] of g.arrows) arrow(ctx, view, tip, toward, colour);
  const at = S(g.text.at);
  if (typeof ctx.translate !== "function" || typeof ctx.fillText !== "function") return; // a context that cannot place text
  ctx.save();
  ctx.translate(at[0], at[1]);
  ctx.rotate((-g.text.angle * Math.PI) / 180);
  ctx.fillStyle = colour;
  if ("font" in ctx) ctx.font = "12px sans-serif";
  if ("textAlign" in ctx) ctx.textAlign = "center";
  ctx.fillText(dimText(d, unit), 0, -4);
  ctx.restore();
}

// The layer (`scene` already without it when hidden), then `preview` ({lines, segs, dims}).
export function paintAnnotations(ctx, view, { scene, preview, palette: pal, unit }) {
  if (!ctx) return;
  const lines = xlinesOf(scene), dims = dimsOf(scene);
  if (!lines.length && !dims.length && !preview) return;
  ctx.save();
  ctx.lineWidth = 1;
  if (lines.length) {
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([10, 4, 2, 4]);
    ctx.beginPath();
    for (const l of lines) across(ctx, view, l.through, l.angle);
    ctx.strokeStyle = pal.legAxis;
    ctx.stroke();
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  }
  for (const d of dims) paintDimension(ctx, view, d, pal.originGlyph, unit);
  if (preview) {
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([6, 4]);
    ctx.beginPath();
    for (const l of preview.lines ?? []) across(ctx, view, l.through, l.angle);
    for (const [a, b] of preview.segs ?? []) { const p = view.worldToScreen(a), q = view.worldToScreen(b); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
    ctx.strokeStyle = pal.ghost;
    ctx.stroke();
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
    for (const d of preview.dims ?? []) paintDimension(ctx, view, d, pal.ghost, unit);
  }
  ctx.restore();
}
