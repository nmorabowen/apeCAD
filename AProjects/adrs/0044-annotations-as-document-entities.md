# ADR 0044 — Annotations: construction lines and dimensions as document entities

**Status:** Proposed (prototype), 2026-12-04. Written on branch `proto/api5` for apeSection's
prototype (its `docs/proto/arch/TARGET.md`, wave 5: "the drawing aids move into apeCAD"). The
owner accepts or rejects it when the branch lands; until then nothing here is in force on
`main`.

Builds on [ADR 0024](0024-section-mode-rc-intent.md) (section mode), [ADR 0026](0026-section-transport-and-client.md)
Errata 3 (log transactions, transport v2), [ADR 0043](0043-section-client-api-5.md) (client API 5;
its Errata 3 is the client side of this record) and [ADR 0023](0023-module-boundaries.md).

## Context

apeSection kept construction lines and dimensions ("drawing aids") in its own project file
(`extra.drawing_aids`), drew them in its own canvas layer, snapped to them through
`setConstructionLines`, and dimensioned its Report figure with its own SVG overlay. That is
apeSection placing geometry, which its ADR-0001 forbids, and it duplicated picking, snapping and
undo that apeCAD already owns. The aids never belonged to the section: moving or deleting one
must not change a run.

## Decision

1. **Two entity kinds**, `ConstructionLine{through_mm, angle_deg, label}` (an infinite line,
   angle folded to [0, 180)) and `Dimension{kind: linear|aligned|radius|diameter, a_mm, b_mm,
   at_mm, axis, anchor_a_id, anchor_b_id, label}`. They live in the Document's entities and its
   ops log, so undo, redo, save and reopen are the log's.
2. **Two ops** (codec `ops/annotation_codec.py`, catalog `catalog/annotation_entries.py`):
   `AddConstructionLine{kind: two_point|horizontal|vertical|angle|offset, point_mm, to_mm,
   angle_deg, from_line_id | edge_mm, distance_mm}` (offset: from a construction line or a face
   edge, on the side of `point_mm`, by `distance_mm` or through the point) and
   `AddDimension{kind, a_mm, b_mm, at_mm, axis, anchor_a_id, anchor_b_id}`. A linear dimension's
   axis, when not given, follows AutoCAD's rule from `at_mm`. Several in one `apply` are ONE
   transaction and one undo step.
3. **Outside the section.** The section draft's `section` block, its `warnings`, the seed and so
   `section_sha256` and every run hash never see them (`draft_v2` filters by kind). An anchor is
   soft: it is not a reference (`referenced_ids`), the scene and the render read its current
   position, Delete of the anchored Point or Bar freezes that end where it was, and moving a
   dimension without its anchor lets go of it.
4. **Edited like everything else.** Translate, Rotate, Mirror, Array, Copy and Delete take
   annotation ids; there is no annotation-only edit op.
5. **Scene and render.** The scene payload carries `construction_lines` and `dimensions` (each
   dimension with `value_mm`) only when the document holds some, so every earlier payload is
   byte for byte the same. `render_svg`/`render_png` and the agent `render` tool take
   `annotations` ("all", "dimensions", "none") and `length_unit` (mm, cm, m, in) and splice a
   `<g class="construction" data-layer="Construction">` group into the `top` view only when it
   is not empty. Show and hide is view state, never document state.

## Alternatives rejected

- **Keep the aids in the host.** It is the duplication this record removes.
- **Put them in the `section` block.** Every aid would change a run hash.
- **Hard anchors (references).** Deleting a bar would delete or refuse to delete its dimensions.

## Consequences

- apeSection converts `extra.drawing_aids` once into one transaction of these ops and drops the
  key; its `drawing_aids_set` verb retires.
- The Report figure takes its dimensions from `render`.
- Tests: `tests/test_annotations.py` (section, lint and seed unchanged; scene and render; anchors;
  undo), `tests/js/section-annotate.test.mjs` (the client).
