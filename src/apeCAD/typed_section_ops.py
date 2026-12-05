"""Typed `Document` methods for the section-mode ops (ADR 0024).

Kept apart from `typed_ops.py` so that C2 and C3 (legs, cover, bar rows) have room.
"""

from __future__ import annotations

from collections.abc import Sequence

from apeCAD.entities import (
    Bar,
    CircularTie,
    ConcreteFace,
    CoverGuide,
    Crosstie,
    EntityId,
    Hoop,
    LegSteel,
    SectionFace,
    WallLeg,
)
from apeCAD.ops import (
    AddBar,
    AddBarRow,
    AddBarsAlongEdge,
    AddBarsOnCircle,
    AddCircularTie,
    AddConcreteFace,
    AddCrosstie,
    AddFaceHole,
    AddHoop,
    AddSectionFace,
    AddSectionOutline,
    AddSteelShape,
    AddWallChain,
    AddWallLeg,
    ClearBarMaterial,
    SetBarSize,
    SetCover,
    SetLegReinforcement,
    SetMaterial,
    SetTieBars,
    SetTransverse,
    VertexRef,
)
from apeCAD.typed_ops import TypedOps


class SectionTypedOps(TypedOps):
    """Mixin: one typed method per section op."""

    def add_concrete_face(
        self,
        point_ids: Sequence[VertexRef],
        material: str,
        *,
        label: str | None = None,
    ) -> ConcreteFace:
        """A solid concrete outline on z = 0, stored counter-clockwise."""
        op = AddConcreteFace(point_ids=tuple(point_ids), material=material, label=label)
        return self._require_produced(self._apply(op), ConcreteFace)

    def add_bar(
        self,
        x_mm: float,
        y_mm: float,
        designation: str,
        *,
        label: str | None = None,
        material: str | None = None,
    ) -> Bar:
        """A bar at (x, y, 0) with a fresh point of its own; `material` names its steel."""
        op = AddBar(
            x_mm=x_mm, y_mm=y_mm, designation=designation, label=label, material=material
        )
        return self._require_produced(self._apply(op), Bar)

    def add_hoop(
        self,
        bar_ids: Sequence[EntityId],
        designation: str,
        spacing_mm: float,
        *,
        hooks: str = "135",
        label: str | None = None,
    ) -> Hoop:
        """A hoop around the bars' strict CCW hull; selection order does not matter."""
        op = AddHoop(
            bar_ids=tuple(bar_ids),
            designation=designation,
            spacing_mm=spacing_mm,
            hooks=hooks,
            label=label,
        )
        return self._require_produced(self._apply(op), Hoop)

    def add_crosstie(
        self,
        bar_a_id: EntityId,
        bar_b_id: EntityId,
        designation: str,
        spacing_mm: float,
        *,
        hooks: str = "135-135",
        label: str | None = None,
    ) -> Crosstie:
        op = AddCrosstie(
            bar_a_id=bar_a_id,
            bar_b_id=bar_b_id,
            designation=designation,
            spacing_mm=spacing_mm,
            hooks=hooks,
            label=label,
        )
        return self._require_produced(self._apply(op), Crosstie)

    def set_tie_bars(self, tie_id: EntityId, bar_ids: Sequence[EntityId]) -> None:
        """Re-route a hoop or a crosstie through `bar_ids`; its id is kept."""
        self._apply(SetTieBars(tie_id=tie_id, bar_ids=tuple(bar_ids)))

    def set_bar_size(self, entity_ids: Sequence[EntityId], designation: str) -> None:
        self._apply(SetBarSize(entity_ids=tuple(entity_ids), designation=designation))

    def set_material(self, entity_ids: Sequence[EntityId], material: str) -> None:
        self._apply(SetMaterial(entity_ids=tuple(entity_ids), material=material))

    def clear_bar_material(self, entity_ids: Sequence[EntityId]) -> None:
        """Bars back to the section's default bar steel (ADR 0043 Errata 8)."""
        self._apply(ClearBarMaterial(entity_ids=tuple(entity_ids)))

    def set_transverse(
        self,
        entity_ids: Sequence[EntityId],
        *,
        designation: str | None = None,
        spacing_mm: float | None = None,
        hooks: str | None = None,
    ) -> None:
        """Size, spacing or hooks of hoops and crossties; None keeps a value."""
        self._apply(
            SetTransverse(
                entity_ids=tuple(entity_ids),
                designation=designation,
                spacing_mm=spacing_mm,
                hooks=hooks,
            )
        )

    def add_section_outline(
        self,
        point_ids: Sequence[VertexRef],
        material: str,
        *,
        label: str | None = None,
    ) -> ConcreteFace:
        """The outline gesture: one solid face on z = 0, stored CCW; a bow-tie is refused."""
        op = AddSectionOutline(point_ids=tuple(point_ids), material=material, label=label)
        return self._require_produced(self._apply(op), ConcreteFace)

    def add_wall_chain(
        self,
        point_ids: Sequence[VertexRef],
        thickness_mm: float | Sequence[float],
        material: str,
        *,
        horizontal: LegSteel | None = None,
        label: str | None = None,
    ) -> ConcreteFace:
        """One outline face around a wall axis, plus one leg per axis segment."""
        thicknesses = (
            (float(thickness_mm),)
            if isinstance(thickness_mm, (int, float))
            else tuple(thickness_mm)
        )
        op = AddWallChain(
            point_ids=tuple(point_ids),
            thickness_mm=thicknesses,
            material=material,
            horizontal=horizontal,
            label=label,
        )
        return self._require_produced(self._apply(op), ConcreteFace)

    def add_wall_leg(
        self,
        start_id: VertexRef,
        end_id: VertexRef,
        thickness_mm: float,
        face_id: EntityId,
        *,
        horizontal: LegSteel | None = None,
        label: str | None = None,
    ) -> WallLeg:
        """A leg on an existing concrete face (a T outline takes three)."""
        op = AddWallLeg(
            start_id=start_id,
            end_id=end_id,
            thickness_mm=thickness_mm,
            face_id=face_id,
            horizontal=horizontal,
            label=label,
        )
        return self._require_produced(self._apply(op), WallLeg)

    def set_leg_reinforcement(
        self, leg_id: EntityId, designation: str, spacing_mm: float, curtains: int
    ) -> None:
        self._apply(
            SetLegReinforcement(
                leg_id=leg_id, designation=designation, spacing_mm=spacing_mm, curtains=curtains
            )
        )

    def set_cover(
        self,
        face_id: EntityId,
        cover_mm: float,
        tie_diameter_mm: float,
        bar_diameter_mm: float,
    ) -> CoverGuide:
        """Create or change the face's cover guide (clear cover to the outside of the tie)."""
        op = SetCover(
            face_id=face_id,
            cover_mm=cover_mm,
            tie_diameter_mm=tie_diameter_mm,
            bar_diameter_mm=bar_diameter_mm,
        )
        return self._require_produced(self._apply(op), CoverGuide)

    def add_bar_row(
        self,
        start_xy_mm: tuple[float, float],
        end_xy_mm: tuple[float, float],
        designation: str,
        *,
        count: int | None = None,
        spacing_mm: float | None = None,
    ) -> tuple[Bar, ...]:
        """A row of bars, by count (ends included) or spacing (remainder centred); one op."""
        op = AddBarRow(
            start_x_mm=start_xy_mm[0],
            start_y_mm=start_xy_mm[1],
            end_x_mm=end_xy_mm[0],
            end_y_mm=end_xy_mm[1],
            designation=designation,
            count=count,
            spacing_mm=spacing_mm,
        )
        self._apply(op)
        return self._bars_placed()

    def add_bars_along_edge(
        self,
        face_id: EntityId,
        edge_index: int,
        designation: str,
        *,
        count: int | None = None,
        spacing_mm: float | None = None,
    ) -> tuple[Bar, ...]:
        """Bars on one edge of the face's bar-centre ring, skipping positions near a bar."""
        op = AddBarsAlongEdge(
            face_id=face_id,
            edge_index=edge_index,
            designation=designation,
            count=count,
            spacing_mm=spacing_mm,
        )
        self._apply(op)
        return self._bars_placed()

    def add_section_face(
        self,
        role: str,
        material: str | None = None,
        *,
        point_ids: Sequence[VertexRef] = (),
        center_id: VertexRef | None = None,
        radius_mm: float | None = None,
        label: str | None = None,
    ) -> SectionFace:
        """A v2 face: a ring (stored CCW) or a circle. Concrete and steel name a material."""
        op = AddSectionFace(
            role=role,
            material=material,
            point_ids=tuple(point_ids),
            center_id=center_id,
            radius_mm=radius_mm,
            label=label,
        )
        return self._require_produced(self._apply(op), SectionFace)

    def add_face_hole(
        self,
        face_id: EntityId,
        *,
        point_ids: Sequence[VertexRef] = (),
        center_id: VertexRef | None = None,
        radius_mm: float | None = None,
    ) -> int:
        """Add a hole (a ring stored CW, or a circle) to a v2 face; returns its hole index."""
        op = AddFaceHole(
            face_id=face_id, point_ids=tuple(point_ids), center_id=center_id, radius_mm=radius_mm
        )
        self._apply(op)
        committed = self._ops[-1]
        assert isinstance(committed, AddFaceHole) and committed.hole_index is not None
        return committed.hole_index

    def add_steel_shape(
        self,
        point_ids: Sequence[VertexRef],
        material: str,
        catalog: str,
        designation: str,
        anchor_mm: tuple[float, float],
        *,
        rotation_deg: float = 0.0,
        label: str | None = None,
    ) -> SectionFace:
        """A steel face from the ring the host resolved; apeCAD keeps only the provenance."""
        op = AddSteelShape(
            point_ids=tuple(point_ids),
            material=material,
            catalog=catalog,
            designation=designation,
            anchor_mm=(float(anchor_mm[0]), float(anchor_mm[1])),
            rotation_deg=rotation_deg,
            label=label,
        )
        return self._require_produced(self._apply(op), SectionFace)

    def add_circular_tie(
        self,
        kind: str,
        center_id: VertexRef,
        centerline_radius_mm: float,
        designation: str,
        pitch_mm: float,
        *,
        label: str | None = None,
    ) -> CircularTie:
        """A spiral (pitch) or a circular hoop (spacing) around a centre on z = 0."""
        op = AddCircularTie(
            kind=kind,
            center_id=center_id,
            centerline_radius_mm=centerline_radius_mm,
            designation=designation,
            pitch_mm=pitch_mm,
            label=label,
        )
        return self._require_produced(self._apply(op), CircularTie)

    def add_bars_on_circle(
        self,
        center_xy_mm: tuple[float, float],
        radius_mm: float,
        count: int,
        designation: str,
        *,
        start_angle_deg: float = 0.0,
        material: str | None = None,
    ) -> tuple[Bar, ...]:
        """`count` bars evenly on a circle of bar centres, the first at `start_angle_deg`."""
        op = AddBarsOnCircle(
            center_x_mm=center_xy_mm[0],
            center_y_mm=center_xy_mm[1],
            radius_mm=radius_mm,
            count=count,
            designation=designation,
            start_angle_deg=start_angle_deg,
            material=material,
        )
        self._apply(op)
        return self._bars_placed()

    def _bars_placed(self) -> tuple[Bar, ...]:
        committed = self._ops[-1]
        assert isinstance(committed, (AddBarRow, AddBarsAlongEdge, AddBarsOnCircle))
        return tuple(self._require_produced(self.entity(i), Bar) for i in committed.bar_ids)
