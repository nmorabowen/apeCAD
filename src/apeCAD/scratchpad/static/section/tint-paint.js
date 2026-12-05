// What feature "tint" paints (ADR 0043 Errata 8, Proposed (prototype)): a face in its group's
// swatch, translucent over its own fill and edged in the swatch; a bar filled with the swatch
// inside its rebar ink. The colours are the canvas roles `tint0..7` (`canvas2d.js`), so both
// themes and a host's `setTheme` apply. No DOM access: it paints on the context it is given.

const FACE_ALPHA = 0.45;

function path(ctx, view, shape) {
  const pt = (p) => view.worldToScreen(p);
  const ring = (r) => { r.forEach((p, i) => (i === 0 ? ctx.moveTo(...pt(p)) : ctx.lineTo(...pt(p)))); ctx.closePath(); };
  const circle = (c, rad) => { const [x, y] = pt(c); ctx.moveTo(x + rad, y); ctx.arc(x, y, rad, 0, Math.PI * 2); };
  ctx.beginPath();
  if (shape.disc) circle(shape.disc.centre, Math.max(2, shape.disc.radius * view.scale));
  else if (shape.loops) for (const l of shape.loops) (l.ring ? ring(l.ring) : circle(l.centre, l.radius * view.scale));
}

// `match` is `tint-feature.js::tintMatch`'s answer; faces first, then bars on top.
export function paintTint(ctx, view, match, groups, pal) {
  const swatch = (i) => pal[`tint${groups[i].swatch}`];
  const order = [...match.items.keys()].filter((k) => match.at[k] >= 0);
  order.sort((a, b) => Number(match.items[a].shape.ref.kind === "bar") - Number(match.items[b].shape.ref.kind === "bar"));
  for (const k of order) {
    const { shape } = match.items[k];
    const colour = swatch(match.at[k]);
    path(ctx, view, shape);
    if (shape.ref.kind === "bar") {
      ctx.fillStyle = colour;
      ctx.fill();
      ctx.strokeStyle = pal.rebar;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      continue;
    }
    const alpha = ctx.globalAlpha;
    ctx.globalAlpha = FACE_ALPHA;
    ctx.fillStyle = colour;
    if (typeof ctx.fill === "function") ctx.fill("evenodd");
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}
