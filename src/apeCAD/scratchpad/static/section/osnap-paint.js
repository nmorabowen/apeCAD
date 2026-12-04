// What the section client draws for its object snaps (client API 5 feature "osnap"; ADR 0043
// Errata 1, Proposed (prototype)): AutoCAD's marker of each mode at the snap point, the dotted
// polar and tracking guides, a small cross on each acquired tracking point, and the tooltip
// beside the cursor. Colours are the canvas's roles (`snap`, `ghost`, `bg`, `axis`,
// `concreteEdge`), so the paper and dark themes and a host's `setTheme` apply. No DOM access:
// it paints on the 2-D context it is given.

// AutoCAD's marker of each mode, centred at (x, y), `s` px from the centre to an edge.
export function markerPath(ctx, mode, x, y, s = 6) {
  ctx.beginPath();
  switch (mode) {
    case "endpoint": ctx.rect(x - s, y - s, 2 * s, 2 * s); break;
    case "midpoint": ctx.moveTo(x, y - s); ctx.lineTo(x + s, y + s * 0.8); ctx.lineTo(x - s, y + s * 0.8); ctx.closePath(); break;
    case "center": ctx.arc(x, y, s, 0, Math.PI * 2); break;
    case "barcentre": // a bar: a circle with its centre marked
      ctx.arc(x, y, s, 0, Math.PI * 2); ctx.moveTo(x - s * 0.4, y); ctx.lineTo(x + s * 0.4, y); ctx.moveTo(x, y - s * 0.4); ctx.lineTo(x, y + s * 0.4); break;
    case "quadrant": ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); break;
    case "cover": // a cover guide: a square with a diagonal
      ctx.rect(x - s, y - s, 2 * s, 2 * s); ctx.moveTo(x - s, y + s); ctx.lineTo(x + s, y - s); break;
    case "intersection": ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y + s); ctx.moveTo(x + s, y - s); ctx.lineTo(x - s, y + s); break;
    case "perpendicular": // the right-angle symbol: an L with a small square in its corner
      ctx.moveTo(x - s, y - s); ctx.lineTo(x - s, y + s); ctx.lineTo(x + s, y + s);
      ctx.moveTo(x - s, y); ctx.lineTo(x, y); ctx.lineTo(x, y + s); break;
    case "hoopcorner": // a bar in a bend: a circle in an L
      ctx.moveTo(x - s, y - s); ctx.lineTo(x - s, y + s); ctx.lineTo(x + s, y + s);
      ctx.moveTo(x + s * 0.45, y - s * 0.05); ctx.arc(x - s * 0.1, y - s * 0.05, s * 0.55, 0, Math.PI * 2); break;
    case "hoopleg": // a bar on a leg: a circle on a line
      ctx.moveTo(x - s, y + s); ctx.lineTo(x + s, y + s); ctx.moveTo(x + s * 0.6, y); ctx.arc(x, y, s * 0.6, 0, Math.PI * 2); break;
    case "nearest": // the hourglass
      ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y - s); ctx.lineTo(x - s, y + s); ctx.lineTo(x + s, y + s); ctx.closePath(); break;
    default: ctx.rect(x - s, y - s, 2 * s, 2 * s);
  }
}

// `state`: the resolved cursor (`osnap-session.js::resolve`); `acquired`: [{point, mode}];
// `sp`: the cursor in px; `tip`: the tooltip's text.
export function paintOsnap(ctx, view, { state, acquired, sp, tip, palette: pal }) {
  if (!ctx || !state || !state.asking) return;
  const toS = (p) => view.worldToScreen(p);
  ctx.save();
  ctx.strokeStyle = pal.ghost;
  ctx.lineWidth = 1.5;
  for (const a of acquired) {
    const [x, y] = toS(a.point);
    ctx.beginPath(); ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y); ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5); ctx.stroke();
  }
  if (state.guides.length > 0) {
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([2, 4]);
    ctx.beginPath();
    const reach = Math.hypot(view.width, view.height) * 2;
    for (const g of state.guides) {
      const [x0, y0] = toS(g.from), a = (g.angle * Math.PI) / 180;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + Math.cos(a) * reach, y0 - Math.sin(a) * reach); // screen y runs down
    }
    ctx.stroke();
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  }
  if (state.mode) {
    const [x, y] = toS(state.point);
    ctx.strokeStyle = pal.snap;
    ctx.lineWidth = 2;
    markerPath(ctx, state.mode, x, y);
    ctx.stroke();
  }
  if (tip && sp) {
    ctx.font = "12px system-ui, sans-serif";
    const w = (typeof ctx.measureText === "function" ? ctx.measureText(tip).width : tip.length * 7) + 10;
    let x = sp[0] + 16;
    const y = sp[1] + 18;
    if (x + w > view.width - 2) x = sp[0] - 16 - w;
    ctx.fillStyle = pal.bg;
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, 19);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 18);
    ctx.fillStyle = pal.concreteEdge;
    ctx.textBaseline = "middle";
    ctx.fillText(tip, x + 5, y + 10);
  }
  ctx.restore();
}
