"""Catalog entries for the annotation ops (ADR 0044). `entries.CATALOG` merges them."""

from __future__ import annotations

from apeCAD.catalog.spec import LABEL, OUTPUT_ID, OpSpec, entry
from apeCAD.ops import AddConstructionLine, AddDimension

_XY = "[x_mm, y_mm]."

ANNOTATION_ENTRIES: tuple[OpSpec, ...] = (
    entry(
        AddConstructionLine,
        "Add a construction line (Construction layer; never part of the section).",
        "entity",
        {
            "kind": '"two_point", "horizontal", "vertical", "angle" or "offset".',
            "point_mm": "A point it passes through, " + _XY + " For an offset, the side to "
            "offset to (or the point it passes through, with no distance_mm).",
            "to_mm": "The second point of a two_point line, " + _XY + " Null otherwise.",
            "angle_deg": "An angle line's angle from +x, degrees. Null otherwise.",
            "from_line_id": "An offset of this construction line; or give edge_mm.",
            "edge_mm": "An offset of this edge, [[x1, y1], [x2, y2]] in mm; or give from_line_id.",
            "distance_mm": "The offset distance, mm, positive; null offsets through point_mm.",
            "label": LABEL,
            "entity_id": OUTPUT_ID,
        },
        {"kind": "horizontal", "point_mm": [0, 250]},
        outputs=("entity_id",),
    ),
    entry(
        AddDimension,
        "Add a dimension (Construction layer; its value follows its anchors).",
        "entity",
        {
            "kind": '"linear" (along x or y), "aligned" (true distance), "radius" or '
            '"diameter" (a the centre, b on the circle).',
            "a_mm": "The first end, " + _XY,
            "b_mm": "The second end, " + _XY,
            "at_mm": "Where the dimension line (or a radius leader's end) sits, " + _XY,
            "axis": 'A linear dimension\'s axis, "x" or "y"; null chooses it from at_mm.',
            "anchor_a_id": "The point or bar the first end was snapped to; it then follows "
            "it. Null for none.",
            "anchor_b_id": "The point or bar the second end was snapped to. Null for none.",
            "label": LABEL,
            "entity_id": OUTPUT_ID,
        },
        {"kind": "aligned", "a_mm": [0, 0], "b_mm": [400, 0], "at_mm": [200, -80]},
        outputs=("entity_id",),
    ),
)
