"""`regular_polygon_column`, version 1: a regular polygonal tied column (ADR 0040 Errata 25).

The polygon is given by what an engineer reads off a drawing, not by its corners: `sides`
(3 to 32), `width` across the flats, `center_mm` (default (0, 0)) and `rotation_deg`
(default 0, counter-clockwise). With no rotation the bottom edge is horizontal: vertex k sits
at angle -90 + 180 / sides + 360 k / sides degrees on the circumscribed circle of radius
(width / 2) / cos(180 / sides). Each vertex is rounded to 1e-9 mm, so the same params give
the same ring on every machine.

The ring is then `polygon_column` version 1's: its cover guide, bars along every edge of the
inset ring at no more than `spacing_max`, and one hull hoop. A refusal `polygon_column` makes
of its `ring` is made here of `width`; any other keeps its param's name. User holes (Errata 13)
are taken as on the centred templates: offsets from `center_mm`.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass

from apeCAD.section.geometry import Point2
from apeCAD.section.templates import holes, polygon_column
from apeCAD.section.templates.plan import Params, Plan, TemplateParamError, number

TEMPLATE = "regular_polygon_column"
VERSION = 1
MIN_SIDES = 3
MAX_SIDES = 32
FIELDS = (
    "material", "bar_material", "center_mm", "sides", "width", "rotation_deg", "cover", "bar",
    "spacing_max", "tie", "tie_spacing",
)  # fmt: skip


@dataclass(frozen=True, slots=True)
class RegularPolygonColumnParams:
    """`regular_polygon_column` v1 parameters; lengths in mm, the rotation in degrees."""

    material: str
    sides: int
    width: float
    cover: float
    bar: str
    spacing_max: float
    tie: str
    tie_spacing: float
    bar_material: str | None = None
    center_mm: Point2 = (0.0, 0.0)
    rotation_deg: float = 0.0


_PASSED = ("material", "bar_material", "cover", "bar", "spacing_max", "tie", "tie_spacing")


def ring_of(sides: int, width: float, center: Point2, rotation_deg: float) -> tuple[Point2, ...]:
    """The counter-clockwise ring of a regular polygon `width` across the flats."""
    radius = (width / 2.0) / math.cos(math.pi / sides)
    start = -90.0 + 180.0 / sides + rotation_deg
    ring: list[Point2] = []
    for k in range(sides):
        angle = math.radians(start + 360.0 * k / sides)
        ring.append(
            (
                round(center[0] + radius * math.cos(angle), 9) + 0.0,
                round(center[1] + radius * math.sin(angle), 9) + 0.0,
            )
        )
    return tuple(ring)


def _base(data: Mapping[str, object]) -> Plan:
    p = Params(TEMPLATE, data, FIELDS)
    sides = p.count("sides", MIN_SIDES)
    if sides > MAX_SIDES:
        raise p.error("sides", f"must be at most {MAX_SIDES}, got {sides}")
    width = p.length("width")
    center = p.point("center_mm", (0.0, 0.0))
    rotation = number(p, "rotation_deg", data["rotation_deg"]) if p.has("rotation_deg") else 0.0
    ring = ring_of(sides, width, center, rotation)
    given = {key: data[key] for key in _PASSED if key in data}
    try:
        return polygon_column.expand_v1({**given, "ring": [list(v) for v in ring]})
    except TemplateParamError as exc:
        param = "width" if exc.param == "ring" else exc.param
        message = str(exc).split(f"{exc.template}: {exc.param}: ", 1)[-1]
        raise TemplateParamError(TEMPLATE, param, message) from None


def expand_v1(data: Mapping[str, object]) -> Plan:
    """The `regular_polygon_column` v1 plan of a parameter mapping, holes included."""
    return holes.expand_with_holes(TEMPLATE, FIELDS, _base, data, centred=True)
