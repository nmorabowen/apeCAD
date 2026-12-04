"""JSON codec for the annotation ops (ADR 0044). `apeCAD.ops` asks it first, as the template
codec. A coordinate pair is `[x_mm, y_mm]`."""

from __future__ import annotations

from apeCAD.errors import DocumentError
from apeCAD.ops.annotations import XY, AddConstructionLine, AddDimension, AnnotationOp
from apeCAD.ops.values import as_float, as_optional_entity_id, as_optional_str, as_str


def _xy(name: str, value: object) -> XY:
    if not isinstance(value, list) or len(value) != 2:  # pyright: ignore[reportUnknownArgumentType]
        raise DocumentError(f"{name} must be [x_mm, y_mm], got {value!r}")
    pair: list[object] = value  # pyright: ignore[reportUnknownVariableType]
    return (as_float(f"{name}[0]", pair[0]), as_float(f"{name}[1]", pair[1]))


def _opt_xy(name: str, value: object) -> XY | None:
    return None if value is None else _xy(name, value)


def _opt_float(name: str, value: object) -> float | None:
    return None if value is None else as_float(name, value)


def _pair(p: XY | None) -> list[float] | None:
    return None if p is None else [p[0], p[1]]


def annotation_op_to_dict(op: AnnotationOp) -> dict[str, object]:
    if isinstance(op, AddConstructionLine):
        return {
            "op": "AddConstructionLine",
            "kind": op.kind,
            "point_mm": _pair(op.point_mm),
            "to_mm": _pair(op.to_mm),
            "angle_deg": op.angle_deg,
            "from_line_id": op.from_line_id,
            "edge_mm": None if op.edge_mm is None else [_pair(op.edge_mm[0]), _pair(op.edge_mm[1])],
            "distance_mm": op.distance_mm,
            "label": op.label,
            "entity_id": op.entity_id,
        }
    return {
        "op": "AddDimension",
        "kind": op.kind,
        "a_mm": _pair(op.a_mm),
        "b_mm": _pair(op.b_mm),
        "at_mm": _pair(op.at_mm),
        "axis": op.axis,
        "anchor_a_id": op.anchor_a_id,
        "anchor_b_id": op.anchor_b_id,
        "label": op.label,
        "entity_id": op.entity_id,
    }


def parse_annotation_op(kind: object, payload: dict[str, object]) -> AnnotationOp | None:
    """The annotation op `payload` names, or None for any other op."""
    if kind == "AddConstructionLine":
        edge = payload.get("edge_mm")
        if edge is not None and (not isinstance(edge, list) or len(edge) != 2):  # pyright: ignore[reportUnknownArgumentType]
            raise DocumentError(f"edge_mm must be [[x1, y1], [x2, y2]], got {edge!r}")
        ends: list[object] | None = edge  # pyright: ignore[reportUnknownVariableType]
        return AddConstructionLine(
            kind=as_str("kind", payload["kind"]),
            point_mm=_xy("point_mm", payload["point_mm"]),
            to_mm=_opt_xy("to_mm", payload.get("to_mm")),
            angle_deg=_opt_float("angle_deg", payload.get("angle_deg")),
            from_line_id=as_optional_entity_id(payload.get("from_line_id")),
            edge_mm=None
            if ends is None
            else (_xy("edge_mm[0]", ends[0]), _xy("edge_mm[1]", ends[1])),
            distance_mm=_opt_float("distance_mm", payload.get("distance_mm")),
            label=as_optional_str(payload.get("label")),
            entity_id=as_optional_entity_id(payload.get("entity_id")),
        )
    if kind == "AddDimension":
        axis = payload.get("axis")
        return AddDimension(
            kind=as_str("kind", payload["kind"]),
            a_mm=_xy("a_mm", payload["a_mm"]),
            b_mm=_xy("b_mm", payload["b_mm"]),
            at_mm=_xy("at_mm", payload["at_mm"]),
            axis=None if axis is None else as_str("axis", axis),
            anchor_a_id=as_optional_entity_id(payload.get("anchor_a_id")),
            anchor_b_id=as_optional_entity_id(payload.get("anchor_b_id")),
            label=as_optional_str(payload.get("label")),
            entity_id=as_optional_entity_id(payload.get("entity_id")),
        )
    return None
