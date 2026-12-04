"""Annotations (ADR 0044, Proposed (prototype)): the pure geometry of construction lines and
dimensions. No state, no document: the handlers (`draft/annotate.py`), the scene payload and
the render read the same answers here.

A construction line is `{through, angle}` (angle in [0, 180) degrees). A dimension measures
between two ends that are, each, an anchor's current position (a point or a bar centre) or the
stored point. `linear` measures along x or y (AutoCAD's DIMLINEAR: chosen from where the
dimension line sits when not given), `aligned` the true distance, `radius` and `diameter` from
the centre `a` to `b` on the circle.
"""

from __future__ import annotations

import math
from collections.abc import Mapping

from apeCAD.entities import (
    Bar,
    ConstructionLine,
    Dimension,
    DimensionAxis,
    Entity,
    EntityId,
    Point,
)
from apeCAD.errors import DocumentError

XY = tuple[float, float]

DIMENSION_KINDS = ("linear", "aligned", "radius", "diameter")
LINE_KINDS = ("two_point", "horizontal", "vertical", "angle", "offset")
AXES = ("x", "y")
MAX_COORD_MM = 1.0e7
"""The largest coordinate an annotation takes, mm (10 km): far beyond any section."""

ANNOTATION_KINDS = (ConstructionLine, Dimension)


def fold_deg(angle: float) -> float:
    """A line's angle in [0, 180): a line at 200° is the line at 20°."""
    folded = angle % 180.0
    return 0.0 if math.isclose(folded, 180.0) or abs(folded) < 1e-12 else folded


def require_xy(name: str, value: XY) -> XY:
    """A finite coordinate pair within ±`MAX_COORD_MM`, as floats."""
    x, y = float(value[0]), float(value[1])
    for v in (x, y):
        if not math.isfinite(v) or abs(v) > MAX_COORD_MM:
            raise DocumentError(f"{name}: {v!r} is not a coordinate in mm within ±{MAX_COORD_MM:g}")
    return (x, y)


def direction(angle_deg: float) -> XY:
    a = math.radians(angle_deg)
    return (math.cos(a), math.sin(a))


def line_through(p: XY, q: XY) -> tuple[XY, float]:
    """The construction line through two distinct points."""
    dx, dy = q[0] - p[0], q[1] - p[1]
    if math.hypot(dx, dy) <= 1e-9:
        raise DocumentError("a construction line through two points needs two distinct points")
    return p, fold_deg(math.degrees(math.atan2(dy, dx)))


def offset_line(through: XY, angle_deg: float, side: XY, distance_mm: float | None) -> XY:
    """The point the parallel at `distance_mm` (or through `side`, when None) passes through,
    on `side`'s side of the line `{through, angle}`."""
    d = direction(angle_deg)
    n = (-d[1], d[0])
    s = (side[0] - through[0]) * n[0] + (side[1] - through[1]) * n[1]
    if distance_mm is None:
        if abs(s) <= 1e-9:
            raise DocumentError("an offset through a point on the line is the line itself")
        return (through[0] + n[0] * s, through[1] + n[1] * s)
    if not math.isfinite(distance_mm) or distance_mm <= 0.0:
        raise DocumentError(f"an offset distance must be positive, got {distance_mm!r}")
    if abs(s) <= 1e-9:
        raise DocumentError("pick the side of the offset off the line")
    k = distance_mm if s > 0 else -distance_mm
    return (through[0] + n[0] * k, through[1] + n[1] * k)


def linear_axis(a: XY, b: XY, at: XY) -> DimensionAxis:
    """AutoCAD's DIMLINEAR rule: above or below the two ends, horizontal (`x`); beside them,
    vertical (`y`); inside their box, along the larger extent."""
    out_x = max(min(a[0], b[0]) - at[0], at[0] - max(a[0], b[0]), 0.0)
    out_y = max(min(a[1], b[1]) - at[1], at[1] - max(a[1], b[1]), 0.0)
    if out_x == 0.0 and out_y == 0.0:
        return "x" if abs(b[0] - a[0]) >= abs(b[1] - a[1]) else "y"
    return "x" if out_y >= out_x else "y"


def anchor_xy(entities: Mapping[EntityId, Entity], anchor_id: EntityId | None) -> XY | None:
    """Where an anchor is now: a point, or a bar's centre; None when it is gone."""
    if anchor_id is None:
        return None
    entity = entities.get(anchor_id)
    if isinstance(entity, Bar):
        entity = entities.get(entity.point_id)
    if isinstance(entity, Point):
        return (entity.xyz_mm.x_mm, entity.xyz_mm.y_mm)
    return None


def is_anchor(entities: Mapping[EntityId, Entity], anchor_id: EntityId) -> bool:
    return isinstance(entities.get(anchor_id), (Point, Bar))


def dimension_ends(entities: Mapping[EntityId, Entity], dim: Dimension) -> tuple[XY, XY]:
    """The two measured ends now: each anchor's position, else the stored point."""
    a = anchor_xy(entities, dim.anchor_a_id) or dim.a_mm
    b = anchor_xy(entities, dim.anchor_b_id) or dim.b_mm
    return a, b


def measure(kind: str, a: XY, b: XY, axis: str | None) -> float:
    """A dimension's value, mm."""
    if kind == "linear":
        return abs(b[0] - a[0]) if axis != "y" else abs(b[1] - a[1])
    r = math.hypot(b[0] - a[0], b[1] - a[1])
    return 2.0 * r if kind == "diameter" else r


def dimension_value(entities: Mapping[EntityId, Entity], dim: Dimension) -> float:
    a, b = dimension_ends(entities, dim)
    return measure(dim.kind, a, b, dim.axis)


def construction_item(line: ConstructionLine) -> dict[str, object]:
    """A scene item: `{entity_id, through_mm, angle_deg, label}`."""
    return {
        "entity_id": line.entity_id,
        "through_mm": [line.through_mm[0], line.through_mm[1]],
        "angle_deg": line.angle_deg,
        "label": line.label,
    }


def dimension_item(entities: Mapping[EntityId, Entity], dim: Dimension) -> dict[str, object]:
    """A scene item, its ends resolved: `{entity_id, kind, axis, a_mm, b_mm, at_mm,
    anchor_a_id, anchor_b_id, value_mm, label}`."""
    a, b = dimension_ends(entities, dim)
    return {
        "entity_id": dim.entity_id,
        "kind": dim.kind,
        "axis": dim.axis,
        "a_mm": [a[0], a[1]],
        "b_mm": [b[0], b[1]],
        "at_mm": [dim.at_mm[0], dim.at_mm[1]],
        "anchor_a_id": dim.anchor_a_id,
        "anchor_b_id": dim.anchor_b_id,
        "value_mm": measure(dim.kind, a, b, dim.axis),
        "label": dim.label,
    }


def annotation_lists(entities: Mapping[EntityId, Entity]) -> dict[str, object]:
    """The scene's `construction_lines` and `dimensions`, in id order; NOTHING when the
    document holds none, so a scene without annotations is byte for byte API 4's."""
    ordered = [entities[i] for i in sorted(entities)]
    lines = [construction_item(e) for e in ordered if isinstance(e, ConstructionLine)]
    dims = [dimension_item(entities, e) for e in ordered if isinstance(e, Dimension)]
    out: dict[str, object] = {}
    if lines:
        out["construction_lines"] = lines
    if dims:
        out["dimensions"] = dims
    return out
