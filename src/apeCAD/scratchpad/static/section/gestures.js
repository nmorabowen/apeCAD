// What a point does in each tool of the section client, and how a multi-point shape commits:
// moved unchanged out of `apecad-section.js::create` (client API 5 split, ADR 0043, Proposed
// (prototype)) so that file stays under ADR 0023's 600 lines. Each commit is one op through
// `ctx.commit(op)`, which the editor sends as one transaction where its transport takes them.
// No DOM, no module-scope state.
//
// ctx: {v2, tool(), scene(), params, selectedIds, pts(), barIds(), clearPts(), clearBars(),
//       snap(), commit(op), redraw()}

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
      await ctx.commit({ op: "AddHoop", bar_ids: ids, designation: String(params.hoop_designation || "Ø10"), spacing_mm: Number(params.spacing_mm || 100), hooks: String(params.hooks || "135") });
    }
  }

  async function pointInput(pt, hit, typed) {
    const tool = ctx.tool(), scene = ctx.scene(), snap = ctx.snap(), pts = ctx.pts(), barIds = ctx.barIds();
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
      const barId = hit?.kind === "Bar" ? hit.id : snap?.kind === "bar" ? snap.id : null;
      if (barId != null) {
        if (barIds.length >= 3 && barIds[0] === barId) await commit(tool);
        else if (!barIds.includes(barId)) barIds.push(barId);
      }
      ctx.redraw();
    } else if (tool === "crosstie") {
      const barId = hit?.kind === "Bar" ? hit.id : snap?.kind === "bar" ? snap.id : null;
      if (barId != null && !barIds.includes(barId)) {
        barIds.push(barId);
        if (barIds.length >= 2) {
          const [a, b] = barIds;
          ctx.clearBars();
          await ctx.commit({ op: "AddCrosstie", bar_a_id: a, bar_b_id: b, designation: String(params.hoop_designation || "Ø10"), spacing_mm: Number(params.spacing_mm || 100), hooks: String(params.crosstie_hooks || "135-135") });
        }
      }
      ctx.redraw();
    }
  }

  return { pointInput, commit };
}
