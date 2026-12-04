"""Handlers of the annotation ops (ADR 0044), and how annotations follow a modify.

Construction lines and dimensions are entities of the draft, so they are picked, moved,
copied and deleted by the same ops as everything else (Translate, Rotate, Mirror,
ArrayLinear, ArrayPolar, Delete), and undone with them. They never reach the `section`
block, its lint or its seed (`section/` reads only section kinds). A dimension's anchor (a
point or a bar it was snapped to) is soft: deleting the anchor keeps the dimension, its end
frozen where the anchor last was.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import replace

from apeCAD.annotations import (
    anchor_xy,
    direction,
    fold_deg,
    is_anchor,
    line_through,
    linear_axis,
    offset_line,
)
from apeCAD.draft.state import DraftState
from apeCAD.entities import ConstructionLine, Dimension, EntityId
from apeCAD.errors import DocumentError
from apeCAD.geometry import XYZ
from apeCAD.ops import AddConstructionLine, AddDimension

XY = tuple[float, float]
Mapper = Callable[[XYZ], XYZ]


def add_construction_line(state: DraftState, op: AddConstructionLine) -> AddConstructionLine:
    through, angle = _line_of(state, op)
    state.reject_taken_label(op.label)
    entity_id = state.allocate_id(op.entity_id)
    state.register_label(entity_id, op.label)
    state.entities[entity_id] = ConstructionLine(
        entity_id=entity_id, through_mm=through, angle_deg=angle, label=op.label
    )
    return replace(op, entity_id=entity_id)


def _line_of(state: DraftState, op: AddConstructionLine) -> tuple[XY, float]:
    p = op.point_mm
    if op.kind == "two_point":
        assert op.to_mm is not None  # the op checked it
        return line_through(p, op.to_mm)
    if op.kind == "horizontal":
        return p, 0.0
    if op.kind == "vertical":
        return p, 90.0
    if op.kind == "angle":
        assert op.angle_deg is not None
        return p, fold_deg(op.angle_deg)
    if op.from_line_id is not None:
        base = state.entities.get(op.from_line_id)
        if not isinstance(base, ConstructionLine):
            raise DocumentError(f"entity {op.from_line_id} is not a construction line")
        through, angle = base.through_mm, base.angle_deg
    else:
        assert op.edge_mm is not None
        through, angle = line_through(op.edge_mm[0], op.edge_mm[1])
    return offset_line(through, angle, p, op.distance_mm), angle


def add_dimension(state: DraftState, op: AddDimension) -> AddDimension:
    for anchor in (op.anchor_a_id, op.anchor_b_id):
        if anchor is not None and not is_anchor(state.entities, anchor):
            raise DocumentError(f"a dimension is anchored to a point or a bar, not {anchor}")
    a = anchor_xy(state.entities, op.anchor_a_id) or op.a_mm
    b = anchor_xy(state.entities, op.anchor_b_id) or op.b_mm
    if abs(b[0] - a[0]) <= 1e-9 and abs(b[1] - a[1]) <= 1e-9:
        raise DocumentError("a dimension's two ends are the same point")
    axis = op.axis
    if op.kind == "linear" and axis is None:
        axis = linear_axis(a, b, op.at_mm)
    state.reject_taken_label(op.label)
    entity_id = state.allocate_id(op.entity_id)
    state.register_label(entity_id, op.label)
    state.entities[entity_id] = Dimension(
        entity_id=entity_id,
        kind=op.kind,  # pyright: ignore[reportArgumentType]  # the op checked it
        a_mm=a,
        b_mm=b,
        at_mm=op.at_mm,
        axis=axis,  # pyright: ignore[reportArgumentType]
        anchor_a_id=op.anchor_a_id,
        anchor_b_id=op.anchor_b_id,
        label=op.label,
    )
    return replace(op, entity_id=entity_id, axis=axis)


# --- following a modify -------------------------------------------------------------------------


def _map_xy(mapper: Mapper, p: XY) -> XY:
    q = mapper(XYZ(p[0], p[1], 0.0))
    return (q.x_mm, q.y_mm)


def _mapped_line(line: ConstructionLine, mapper: Mapper) -> tuple[XY, float]:
    d = direction(line.angle_deg)
    p = line.through_mm
    q = (p[0] + 1000.0 * d[0], p[1] + 1000.0 * d[1])
    return line_through(_map_xy(mapper, p), _map_xy(mapper, q))


def move_annotations(
    state: DraftState, entity_ids: Iterable[EntityId], mapper: Mapper, moved: set[EntityId]
) -> bool:
    """Move the picked annotations by `mapper`; True when any moved. A dimension's anchored
    end goes with its anchor when the anchor moved too, and is let go otherwise."""
    any_moved = False
    for entity_id in entity_ids:
        entity = state.entities.get(entity_id)
        if isinstance(entity, ConstructionLine):
            through, angle = _mapped_line(entity, mapper)
            state.entities[entity_id] = replace(entity, through_mm=through, angle_deg=angle)
            any_moved = True
        elif isinstance(entity, Dimension):
            state.entities[entity_id] = _moved_dimension(state, entity, mapper, moved)
            any_moved = True
    return any_moved


def _moved_dimension(
    state: DraftState, dim: Dimension, mapper: Mapper, moved: set[EntityId]
) -> Dimension:
    def end(anchor: EntityId | None, stored: XY) -> tuple[XY, EntityId | None]:
        here = anchor_xy(state.entities, anchor)
        if here is not None and anchor is not None and _anchor_moved(state, anchor, moved):
            return here, anchor  # already moved with its anchor
        return _map_xy(mapper, here or stored), None

    a, anchor_a = end(dim.anchor_a_id, dim.a_mm)
    b, anchor_b = end(dim.anchor_b_id, dim.b_mm)
    axis = dim.axis
    at = _map_xy(mapper, dim.at_mm)
    if dim.kind == "linear":
        axis = linear_axis(a, b, at)
    return replace(
        dim, a_mm=a, b_mm=b, at_mm=at, axis=axis, anchor_a_id=anchor_a, anchor_b_id=anchor_b
    )


def _anchor_moved(state: DraftState, anchor: EntityId, moved: set[EntityId]) -> bool:
    entity = state.entities.get(anchor)
    point_id = getattr(entity, "point_id", anchor)
    return point_id in moved


def clone_annotation(
    state: DraftState, entity_id: EntityId, new_id: EntityId, mapper: Mapper
) -> bool:
    """Store at `new_id` a copy of annotation `entity_id` through `mapper` (an array); False
    when it is not an annotation. A copy keeps no anchor and no label."""
    entity = state.entities.get(entity_id)
    if isinstance(entity, ConstructionLine):
        through, angle = _mapped_line(entity, mapper)
        state.entities[new_id] = ConstructionLine(new_id, through, angle)
        return True
    if isinstance(entity, Dimension):
        here = _moved_dimension(state, entity, mapper, set())
        state.entities[new_id] = replace(here, entity_id=new_id, label=None)
        return True
    return False


def detach_anchors(state: DraftState, dropped: Iterable[EntityId]) -> None:
    """Before `dropped` goes: a dimension anchored to one keeps that end where it is now."""
    gone = set(dropped)
    for entity in list(state.entities.values()):
        if not isinstance(entity, Dimension) or entity.entity_id in gone:
            continue
        if entity.anchor_a_id not in gone and entity.anchor_b_id not in gone:
            continue
        a, b = entity.a_mm, entity.b_mm
        anchor_a, anchor_b = entity.anchor_a_id, entity.anchor_b_id
        if anchor_a in gone:
            a, anchor_a = anchor_xy(state.entities, anchor_a) or a, None
        if anchor_b in gone:
            b, anchor_b = anchor_xy(state.entities, anchor_b) or b, None
        state.entities[entity.entity_id] = replace(
            entity, a_mm=a, b_mm=b, anchor_a_id=anchor_a, anchor_b_id=anchor_b
        )
