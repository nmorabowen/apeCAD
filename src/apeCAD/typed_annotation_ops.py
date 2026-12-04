"""Typed `Document` methods for the annotation ops (ADR 0044): construction lines and
dimensions on the Construction layer, never in the section."""

from __future__ import annotations

from apeCAD.entities import ConstructionLine, Dimension, EntityId
from apeCAD.ops import AddConstructionLine, AddDimension
from apeCAD.typed_ops import TypedOps

XY = tuple[float, float]


class AnnotationTypedOps(TypedOps):
    """Add construction lines and dimensions."""

    def add_construction_line(
        self,
        kind: str,
        point_mm: XY,
        *,
        to_mm: XY | None = None,
        angle_deg: float | None = None,
        from_line_id: EntityId | None = None,
        edge_mm: tuple[XY, XY] | None = None,
        distance_mm: float | None = None,
        label: str | None = None,
    ) -> ConstructionLine:
        op = AddConstructionLine(
            kind=kind,
            point_mm=point_mm,
            to_mm=to_mm,
            angle_deg=angle_deg,
            from_line_id=from_line_id,
            edge_mm=edge_mm,
            distance_mm=distance_mm,
            label=label,
        )
        return self._require_produced(self._apply(op), ConstructionLine)

    def add_dimension(
        self,
        kind: str,
        a_mm: XY,
        b_mm: XY,
        at_mm: XY,
        *,
        axis: str | None = None,
        anchor_a_id: EntityId | None = None,
        anchor_b_id: EntityId | None = None,
        label: str | None = None,
    ) -> Dimension:
        op = AddDimension(
            kind=kind,
            a_mm=a_mm,
            b_mm=b_mm,
            at_mm=at_mm,
            axis=axis,
            anchor_a_id=anchor_a_id,
            anchor_b_id=anchor_b_id,
            label=label,
        )
        return self._require_produced(self._apply(op), Dimension)
