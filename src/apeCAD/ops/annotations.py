"""The annotation ops (ADR 0044, Proposed (prototype)): construction lines and dimensions.

They write the Construction layer, outside the section-draft `section` block: a draft's
`section`, its lint and its seed never read them, so a run hash never moves for them.
`annotation_codec.py` maps them to and from JSON; `apeCAD.ops` asks it before `ops.codec`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from apeCAD.annotations import AXES, DIMENSION_KINDS, LINE_KINDS, require_xy
from apeCAD.entities import EntityId
from apeCAD.errors import DocumentError
from apeCAD.ops.base import optional_label

XY = tuple[float, float]


@dataclass(frozen=True, slots=True)
class AddConstructionLine:
    """An infinite construction line (AutoCAD's XLINE), one of five ways:

    - `two_point`: through `point_mm` and `to_mm`;
    - `horizontal`, `vertical`: through `point_mm`;
    - `angle`: through `point_mm` at `angle_deg`;
    - `offset`: parallel to construction line `from_line_id`, or to the edge `edge_mm`
      ([[x1, y1], [x2, y2]]), at `distance_mm` on `point_mm`'s side (or through `point_mm`
      when `distance_mm` is null).
    """

    kind: str
    point_mm: XY
    to_mm: XY | None = None
    angle_deg: float | None = None
    from_line_id: EntityId | None = None
    edge_mm: tuple[XY, XY] | None = None
    distance_mm: float | None = None
    label: str | None = None
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        if self.kind not in LINE_KINDS:
            raise DocumentError(
                f"construction line kind must be one of {', '.join(LINE_KINDS)}, got {self.kind!r}"
            )
        object.__setattr__(self, "point_mm", require_xy("point_mm", self.point_mm))
        need = {"two_point": "to_mm", "angle": "angle_deg"}.get(self.kind)
        if need is not None and getattr(self, need) is None:
            raise DocumentError(f"a {self.kind} construction line needs {need}")
        if self.to_mm is not None:
            object.__setattr__(self, "to_mm", require_xy("to_mm", self.to_mm))
        if self.angle_deg is not None and not math.isfinite(self.angle_deg):
            raise DocumentError(f"angle_deg must be finite, got {self.angle_deg!r}")
        if self.kind == "offset" and (self.from_line_id is None) == (self.edge_mm is None):
            raise DocumentError("an offset construction line takes from_line_id or edge_mm")
        if self.edge_mm is not None:
            edge = (
                require_xy("edge_mm[0]", self.edge_mm[0]),
                require_xy("edge_mm[1]", self.edge_mm[1]),
            )
            object.__setattr__(self, "edge_mm", edge)
        if self.distance_mm is not None and not (
            math.isfinite(self.distance_mm) and self.distance_mm > 0.0
        ):
            raise DocumentError(f"distance_mm must be positive, got {self.distance_mm!r}")
        object.__setattr__(self, "label", optional_label(self.label))


@dataclass(frozen=True, slots=True)
class AddDimension:
    """A dimension (DIMLINEAR, DIMALIGNED, DIMRADIUS, DIMDIAMETER) between `a_mm` and `b_mm`,
    its line at `at_mm`. `anchor_a_id` / `anchor_b_id` name the point or bar an end was snapped
    to: the end then follows it. `axis` (`x` or `y`) is a linear dimension's; null is chosen
    from `at_mm` and recorded."""

    kind: str
    a_mm: XY
    b_mm: XY
    at_mm: XY
    axis: str | None = None
    anchor_a_id: EntityId | None = None
    anchor_b_id: EntityId | None = None
    label: str | None = None
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        if self.kind not in DIMENSION_KINDS:
            raise DocumentError(
                f"dimension kind must be one of {', '.join(DIMENSION_KINDS)}, got {self.kind!r}"
            )
        for name in ("a_mm", "b_mm", "at_mm"):
            object.__setattr__(self, name, require_xy(name, getattr(self, name)))
        if self.axis is not None and (self.kind != "linear" or self.axis not in AXES):
            raise DocumentError(f"axis is a linear dimension's, x or y; got {self.axis!r}")
        object.__setattr__(self, "label", optional_label(self.label))


AnnotationOp = AddConstructionLine | AddDimension
ANNOTATION_OPS = (AddConstructionLine, AddDimension)
