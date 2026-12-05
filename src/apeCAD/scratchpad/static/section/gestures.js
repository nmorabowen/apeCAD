// What a point does in each tool of the section client, and how a multi-point shape commits:
// moved unchanged out of `apecad-section.js::create` (client API 5 split, ADR 0043, Proposed
// (prototype)) so that file stays under ADR 0023's 600 lines. Each commit is one op through
// `ctx.commit(op)`, which the editor sends as one transaction where its transport takes them.
// No DOM, no module-scope state.
//
// ctx: {v2, tool(), scene(), params, selectedIds, pts(), barIds(), clearPts(), clearBars(),
//       snap(), commit(op), redraw(), byPoints(), commitOps(ops), tell(text, level, code)}
//
// By points (feature "modify", ADR 0043 Errata 2, Proposed (prototype); `byPoints()` true): a
// hoop or crosstie pick off every bar is a point, a seat; the commit places a bar of the bar size
// at each seat and ties them in ONE transaction (`{"$created": k}` refers to the k-th op's bar).

import { barDiameterMm } from "./transport.js";
import { barCentre } from "./selection.js";
import { newCrosstieHooks } from "./crosstie-hooks.js";

// The ops of a tie through `entries` (a bar id, or {pt} a seat): AddBar per seat, then the tie.
export function seatOps(entries, designation) {
  const ops = [], refs = [];
  for (const e of entries) {
    if (typeof e === "number") refs.push(e);
    else { refs.push({ $created: ops.length }); ops.push({ op: "AddBar", x_mm: e.pt[0], y_mm: e.pt[1], designation }); }
  }
  return { ops, refs };
}

export function createGestures(ctx) {
  const { params } = ctx;
  const material = () => String(params.material || "concrete");
  const xyz = (p) => ({ xyz: [p[0], p[1], 0] });

  async function commit(tool) {
    const pts = ctx.pts(), barIds = ctx.barIds();
    if (ctx.v2 && (await ctx.v2.commit(tool))) return;
    if ((tool === "polygon" || tool === "opening") && pts.length >= 3) {
      const ring = pts.slice();
      ctx.clearPts();
      if (tool === "opening") {
        const faceId = ctx.scene().concrete_faces[0]?.id;
        if (faceId != null) await ctx.commit({ op: "AddOpening", face_id: faceId, polygon: ring });
      } else {
        await ctx.commit({ op: "AddSectionOutline", point_ids: ring.map(xyz), material: material() });
      }
    } else if (tool === "wall-chain" && pts.length >= 2) {
      const axis = pts.slice();
      ctx.clearPts();
      await ctx.commit({ op: "AddWallChain", point_ids: axis.map(xyz), thickness_mm: [Number(params.thickness_mm || 250)], material: material() });
    } else if (tool === "hoop" && barIds.length >= 3) {
      const ids = barIds.slice();
      ctx.clearBars();
      const hoop = { op: "AddHoop", bar_ids: ids, designation: String(params.hoop_designation || "Ø10"), spacing_mm: Number(params.spacing_mm || 100), hooks: String(params.hooks || "135") };
      if (ids.every((e) => typeof e === "number")) await ctx.commit(hoop);
      else await placeTie(ids, (refs) => ({ ...hoop, bar_ids: refs }), "Hoop");
    }
  }

  // A tie with seats: its new bars and itself in one transaction, then what was placed, said.
  async function placeTie(entries, tie, name) {
    const bar = String(params.designation || "Ø16"), { ops, refs } = seatOps(entries, bar);
    const res = await ctx.commitOps([...ops, tie(refs)]);
    if (!res?.ok) return;
    const n = ops.length, all = entries.length, ring = String(params.hoop_designation || "Ø10");
    const bars = n === 1 ? `1 ${name === "Hoop" ? "corner " : ""}bar ${bar}` : `${n} ${name === "Hoop" ? "corner " : ""}bars ${bar}`;
    ctx.tell(n === all ? `${name} ${ring} placed with ${bars}` : `${name} ${ring} placed on ${all} bars, with ${bars} new`, "info", "PLACED");
  }

  // What a hoop or crosstie pick is: a bar's id, a seat {pt} (by points), or null.
  function pickOf(pt, hit, snap) {
    const barId = hit?.kind === "Bar" ? hit.id : snap?.kind === "bar" ? snap.id : null;
    if (barId != null) return barId;
    return ctx.byPoints?.() ? { pt: [pt[0], pt[1]] } : null;
  }
  const sameSeat = (a, b) => {
    if (typeof a === "number" || typeof b === "number") return a === b;
    const r = barDiameterMm(params.designation) / 2;
    return Math.hypot(a.pt[0] - b.pt[0], a.pt[1] - b.pt[1]) <= r;
  };

  // The rubber band of a hoop or crosstie in progress: its path to the cursor, its seats' bars.
  function ghost(tool, cursor) {
    const entries = ctx.barIds();
    if ((tool !== "hoop" && tool !== "crosstie") || !entries.length || !ctx.byPoints?.()) return undefined;
    const at = entries.map((e) => (typeof e === "number" ? barCentre(ctx.scene(), e) : e.pt)).filter(Boolean);
    const d = barDiameterMm(params.designation);
    return { polyline: [...at, cursor], bars: entries.filter((e) => typeof e !== "number").map((e) => ({ centre: e.pt, diameter_mm: d })) };
  }

  async function pointInput(pt, hit, typed) {
    const tool = ctx.tool(), scene = ctx.scene(), pts = ctx.pts(), barIds = ctx.barIds();
    const snap = typed && ctx.byPoints?.() ? null : ctx.snap(); // by points, a typed point is not the cursor's
    if (ctx.v2 && (await ctx.v2.point(tool, pt, typed ? ctx.v2.hitAt(pt) : hit))) { ctx.redraw(); return; }
    if (tool === "select") {
      ctx.selectedIds.clear();
      if (hit && hit.id != null) ctx.selectedIds.add(hit.id);
      ctx.redraw();
    } else if (tool === "delete") {
      const id = hit?.id ?? ctx.selectedIds.values().next().value;
      if (id != null) { ctx.selectedIds.delete(id); await ctx.commit({ op: "Delete", entity_ids: [id] }); }
    } else if (tool === "rect") {
      pts.push(pt);
      if (pts.length >= 2) {
        const [p0, p1] = pts;
        ctx.clearPts();
        const x0 = Math.min(p0[0], p1[0]), x1 = Math.max(p0[0], p1[0]);
        const y0 = Math.min(p0[1], p1[1]), y1 = Math.max(p0[1], p1[1]);
        if (x1 > x0 && y1 > y0) {
          await ctx.commit({ op: "AddSectionOutline", point_ids: [{ xyz: [x0, y0, 0] }, { xyz: [x1, y0, 0] }, { xyz: [x1, y1, 0] }, { xyz: [x0, y1, 0] }], material: material() });
        }
      }
      ctx.redraw();
    } else if (tool === "polygon" || tool === "opening" || tool === "wall-chain") {
      pts.push(pt);
      ctx.redraw();
    } else if (tool === "wall-leg") {
      pts.push(pt);
      if (pts.length >= 2) {
        const [s, e] = pts;
        ctx.clearPts();
        const faceId = scene.concrete_faces[0]?.id;
        if (faceId != null) {
          await ctx.commit({ op: "AddWallLeg", face_id: faceId, start_id: xyz(s), end_id: xyz(e), thickness_mm: Number(params.thickness_mm || 250) });
        } else {
          await ctx.commit({ op: "AddWallChain", point_ids: [xyz(s), xyz(e)], thickness_mm: [Number(params.thickness_mm || 250)], material: material() });
        }
      }
      ctx.redraw();
    } else if (tool === "cover") {
      const faceId = hit?.kind === "ConcreteFace" ? hit.id : scene.concrete_faces[0]?.id;
      if (faceId != null) {
        await ctx.commit({ op: "SetCover", face_id: faceId, cover_mm: Number(params.cover_mm || 25), tie_diameter_mm: Number(params.tie_diameter_mm || 10), bar_diameter_mm: Number(params.bar_diameter_mm || 16) });
      }
    } else if (tool === "bar") {
      await ctx.commit({ op: "AddBar", x_mm: pt[0], y_mm: pt[1], designation: String(params.designation || "Ø16") });
    } else if (tool === "bar-row") {
      pts.push(pt);
      if (pts.length >= 2) {
        const [p0, p1] = pts;
        ctx.clearPts();
        await ctx.commit({ op: "AddBarRow", start_x_mm: p0[0], start_y_mm: p0[1], end_x_mm: p1[0], end_y_mm: p1[1], designation: String(params.designation || "Ø16"), count: Number(params.count || 4) });
      }
      ctx.redraw();
    } else if (tool === "bars-edge") {
      const faceId = hit?.target_id ?? (hit?.kind === "ConcreteFace" ? hit.id : scene.concrete_faces[0]?.id);
      const edgeIdx = hit?.edge_index ?? snap?.edge_index ?? 0;
      if (faceId != null) {
        await ctx.commit({ op: "AddBarsAlongEdge", face_id: faceId, edge_index: Number(edgeIdx), designation: String(params.designation || "Ø16"), count: Number(params.count || 4) });
      }
    } else if (tool === "hoop") {
      const barId = pickOf(pt, hit, snap);
      if (barId != null) {
        if (barIds.length >= 3 && sameSeat(barIds[0], barId)) await commit(tool);
        else if (!barIds.some((e) => sameSeat(e, barId))) barIds.push(barId);
      }
      ctx.redraw();
    } else if (tool === "crosstie") {
      const barId = pickOf(pt, hit, snap);
      if (barId != null && !barIds.some((e) => sameSeat(e, barId))) {
        barIds.push(barId);
        if (barIds.length >= 2) {
          const [a, b] = barIds;
          ctx.clearBars();
          const tie = { op: "AddCrosstie", bar_a_id: a, bar_b_id: b, designation: String(params.hoop_designation || "Ø10"), spacing_mm: Number(params.spacing_mm || 100), ...newCrosstieHooks(params) };
          if (typeof a === "number" && typeof b === "number") await ctx.commit(tie);
          else await placeTie([a, b], (refs) => ({ ...tie, bar_a_id: refs[0], bar_b_id: refs[1] }), "Crosstie");
        }
      }
      ctx.redraw();
    }
  }

  return { pointInput, commit, ghost };
}
