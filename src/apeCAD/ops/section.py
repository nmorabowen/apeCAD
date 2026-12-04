"""Section-mode ops (ADR 0024): faces, outlines, wall legs, cover, bars, bar layouts, hoops,
crossties.

Ops carry designations only; the handler looks the diameter up in the closed vocabulary
(`section.designations`, P12), so a designation and its diameter can never disagree.
"""

from __future__ import annotations

from dataclasses import dataclass

from apeCAD.entities import EntityId, LegSteel
from apeCAD.errors import DocumentError
from apeCAD.geometry import require_finite
from apeCAD.ops.base import VertexRef, optional_label
from apeCAD.ops.section_faces import (
    AddBarsOnCircle,
    AddCircularTie,
    AddFaceHole,
    AddSectionFace,
    AddSteelShape,
)
from apeCAD.ops.section_ties import SetTieBars, require_hook_fields
from apeCAD.section.designations import diameter_of

HOOP_HOOKS = ("135",)
CROSSTIE_HOOKS = ("135-135", "135-90")


def require_designation_name(designation: str) -> str:
    diameter_of(designation)
    return designation


def require_material(material: str) -> str:
    stripped = material.strip()
    if stripped == "":
        raise DocumentError("material must be a non-empty name")
    return stripped


def optional_material(material: str | None) -> str | None:
    """A bar's optional steel name (ADR 0039 decision 6): None, or a non-empty name."""
    return None if material is None else require_material(material)


def require_spacing(spacing_mm: float) -> float:
    if not require_finite("spacing_mm", spacing_mm) > 0.0:
        raise DocumentError(f"spacing_mm must be positive, got {spacing_mm!r}")
    return spacing_mm


def require_hoop_hooks(hooks: str) -> str:
    if hooks not in HOOP_HOOKS:
        raise DocumentError(f"hoop hooks must be one of {HOOP_HOOKS}, got {hooks!r}")
    return hooks


def require_crosstie_hooks(hooks: str) -> str:
    if hooks == "90-90":
        raise DocumentError('a crosstie with "90-90" hooks is refused; use "135-135" or "135-90"')
    if hooks not in CROSSTIE_HOOKS:
        raise DocumentError(f"crosstie hooks must be one of {CROSSTIE_HOOKS}, got {hooks!r}")
    return hooks


def require_positive(name: str, value: float) -> float:
    if not require_finite(name, value) > 0.0:
        raise DocumentError(f"{name} must be positive, got {value!r}")
    return value


def require_leg_steel(steel: LegSteel) -> LegSteel:
    """A leg's web steel: a vocabulary designation, a positive spacing, 1 or more curtains."""
    require_designation_name(steel.designation)
    require_spacing(steel.spacing_mm)
    if isinstance(steel.curtains, bool) or steel.curtains < 1:
        raise DocumentError(f"curtains must be a positive count, got {steel.curtains!r}")
    return steel


def _require_targets(entity_ids: tuple[EntityId, ...], what: str) -> None:
    if not entity_ids:
        raise DocumentError(f"{what} needs at least one entity id")


@dataclass(frozen=True, slots=True)
class AddConcreteFace:
    """A concrete outline on z = 0. The handler stores the ring counter-clockwise."""

    point_ids: tuple[VertexRef, ...]
    material: str
    label: str | None = None
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "material", require_material(self.material))
        object.__setattr__(self, "label", optional_label(self.label))


@dataclass(frozen=True, slots=True)
class AddBar:
    """A bar at (x, y) on z = 0. Always a fresh Point, never a reused one (ADR 0024)."""

    x_mm: float
    y_mm: float
    designation: str
    label: str | None = None
    entity_id: EntityId | None = None
    point_id: EntityId | None = None
    material: str | None = None

    def __post_init__(self) -> None:
        require_finite("x_mm", self.x_mm)
        require_finite("y_mm", self.y_mm)
        require_designation_name(self.designation)
        object.__setattr__(self, "label", optional_label(self.label))
        object.__setattr__(self, "material", optional_material(self.material))


@dataclass(frozen=True, slots=True)
class AddHoop:
    """A hoop around the selected bars; stored as their strict CCW hull (P2)."""

    bar_ids: tuple[EntityId, ...]
    designation: str
    spacing_mm: float
    hooks: str = "135"
    label: str | None = None
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        require_designation_name(self.designation)
        require_spacing(self.spacing_mm)
        require_hoop_hooks(self.hooks)
        object.__setattr__(self, "label", optional_label(self.label))


@dataclass(frozen=True, slots=True)
class AddCrosstie:
    bar_a_id: EntityId
    bar_b_id: EntityId
    designation: str
    spacing_mm: float
    hooks: str = "135-135"
    label: str | None = None
    entity_id: EntityId | None = None
    # The hook detail (ops/section_ties.py); None is the code default.
    hook_90_end: str | None = None
    bend_diameter_mm: float | None = None
    extension_135_mm: float | None = None
    extension_90_mm: float | None = None

    def __post_init__(self) -> None:
        if self.bar_a_id == self.bar_b_id:
            raise DocumentError(f"a crosstie needs two distinct bars, got {self.bar_a_id} twice")
        require_designation_name(self.designation)
        require_spacing(self.spacing_mm)
        require_crosstie_hooks(self.hooks)
        require_hook_fields(
            self.hook_90_end, self.bend_diameter_mm, self.extension_135_mm, self.extension_90_mm
        )
        object.__setattr__(self, "label", optional_label(self.label))


@dataclass(frozen=True, slots=True)
class SetBarSize:
    entity_ids: tuple[EntityId, ...]
    designation: str

    def __post_init__(self) -> None:
        _require_targets(self.entity_ids, "SetBarSize")
        require_designation_name(self.designation)


@dataclass(frozen=True, slots=True)
class SetMaterial:
    entity_ids: tuple[EntityId, ...]
    material: str

    def __post_init__(self) -> None:
        _require_targets(self.entity_ids, "SetMaterial")
        object.__setattr__(self, "material", require_material(self.material))


@dataclass(frozen=True, slots=True)
class SetTransverse:
    """Change the size, spacing or hooks of hoops and crossties; None keeps a value.

    The crosstie hook fields (ops/section_ties.py) are crosstie-only; `hook_defaults` puts
    the bend diameter and both extensions back to the code's, before any given here."""

    entity_ids: tuple[EntityId, ...]
    designation: str | None = None
    spacing_mm: float | None = None
    hooks: str | None = None
    hook_90_end: str | None = None
    bend_diameter_mm: float | None = None
    extension_135_mm: float | None = None
    extension_90_mm: float | None = None
    hook_defaults: bool = False

    def __post_init__(self) -> None:
        _require_targets(self.entity_ids, "SetTransverse")
        detail = (self.hook_90_end, self.bend_diameter_mm, self.extension_135_mm)
        if (
            self.designation is None
            and self.spacing_mm is None
            and self.hooks is None
            and all(v is None for v in (*detail, self.extension_90_mm))
            and not self.hook_defaults
        ):
            raise DocumentError("SetTransverse needs a designation, a spacing_mm or hooks")
        require_hook_fields(*detail, self.extension_90_mm)
        if self.designation is not None:
            require_designation_name(self.designation)
        if self.spacing_mm is not None:
            require_spacing(self.spacing_mm)
        if self.hooks is not None and not (
            self.hooks in HOOP_HOOKS or self.hooks in CROSSTIE_HOOKS
        ):
            require_crosstie_hooks(self.hooks)  # raises, naming "90-90" when that was sent


@dataclass(frozen=True, slots=True)
class AddSectionOutline:
    """The outline gesture (ADR 0024 decision 3): one solid concrete face from vertices.

    No role argument (P3): every outline is solid. Refuses a ring that is not simple and
    stores it counter-clockwise.
    """

    point_ids: tuple[VertexRef, ...]
    material: str
    label: str | None = None
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "material", require_material(self.material))
        object.__setattr__(self, "label", optional_label(self.label))


@dataclass(frozen=True, slots=True)
class AddWallChain:
    """A wall drawn along its axis: one outline face plus one leg per axis segment.

    `thickness_mm` is one thickness for every segment, or one per segment. `horizontal`
    goes on every leg. The committed op records the outline vertices it resolved as
    `ring` and the legs as `leg_ids`, so replay recreates the same ids.
    """

    point_ids: tuple[VertexRef, ...]
    thickness_mm: tuple[float, ...]
    material: str
    horizontal: LegSteel | None = None
    label: str | None = None
    entity_id: EntityId | None = None
    ring: tuple[VertexRef, ...] | None = None
    leg_ids: tuple[EntityId, ...] = ()

    def __post_init__(self) -> None:
        if len(self.point_ids) < 2:
            raise DocumentError(f"a wall axis needs at least 2 points, got {len(self.point_ids)}")
        segments = len(self.point_ids) - 1
        if len(self.thickness_mm) not in (1, segments):
            raise DocumentError(
                f"a wall axis of {segments} segments takes 1 or {segments} thicknesses, "
                f"got {len(self.thickness_mm)}"
            )
        for k, thickness in enumerate(self.thickness_mm):
            require_positive(f"thickness_mm[{k}]", thickness)
        object.__setattr__(self, "material", require_material(self.material))
        if self.horizontal is not None:
            require_leg_steel(self.horizontal)
        object.__setattr__(self, "label", optional_label(self.label))
        if self.leg_ids and len(self.leg_ids) != segments:
            raise DocumentError(
                f"leg_ids names {len(self.leg_ids)} legs for {segments} axis segments"
            )


@dataclass(frozen=True, slots=True)
class AddWallLeg:
    """A leg on an existing face, for outlines not drawn as a chain (a T: 1 face, 3 legs)."""

    start_id: VertexRef
    end_id: VertexRef
    thickness_mm: float
    face_id: EntityId
    horizontal: LegSteel | None = None
    label: str | None = None
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        require_positive("thickness_mm", self.thickness_mm)
        if self.horizontal is not None:
            require_leg_steel(self.horizontal)
        object.__setattr__(self, "label", optional_label(self.label))


@dataclass(frozen=True, slots=True)
class SetLegReinforcement:
    """Set a wall leg's horizontal web steel (ADR 0024 P4)."""

    leg_id: EntityId
    designation: str
    spacing_mm: float
    curtains: int

    def __post_init__(self) -> None:
        require_leg_steel(LegSteel(self.designation, self.spacing_mm, self.curtains))


@dataclass(frozen=True, slots=True)
class SetCover:
    """Create or change a face's cover guide; a face has at most one.

    Clear cover is to the outside of the transverse bar (ADR 0024 open q6, proposed).
    `tie_diameter_mm` may be 0 for a wall without hoops. The committed op records the
    guide's id in `entity_id`.
    """

    face_id: EntityId
    cover_mm: float
    tie_diameter_mm: float
    bar_diameter_mm: float
    entity_id: EntityId | None = None

    def __post_init__(self) -> None:
        require_positive("cover_mm", self.cover_mm)
        if not require_finite("tie_diameter_mm", self.tie_diameter_mm) >= 0.0:
            raise DocumentError(
                f"tie_diameter_mm must be 0 or more, got {self.tie_diameter_mm!r}"
            )
        require_positive("bar_diameter_mm", self.bar_diameter_mm)


def _require_count_or_spacing(count: int | None, spacing_mm: float | None) -> None:
    if (count is None) == (spacing_mm is None):
        raise DocumentError("give exactly one of count and spacing_mm")
    if count is not None and (isinstance(count, bool) or count < 2):
        raise DocumentError(f"count must be 2 or more (both ends hold a bar), got {count!r}")
    if spacing_mm is not None:
        require_spacing(spacing_mm)


def _require_recorded(bar_ids: tuple[EntityId, ...], bar_point_ids: tuple[EntityId, ...]) -> None:
    if len(bar_ids) != len(bar_point_ids):
        raise DocumentError(
            f"bar_ids records {len(bar_ids)} bars but bar_point_ids {len(bar_point_ids)} points"
        )


@dataclass(frozen=True, slots=True)
class AddBarRow:
    """A row of bars from start to end on z = 0: one gesture, one op (ADR 0024 decision 3).

    By `count`, the bars split the row evenly, both ends included. By `spacing_mm`, the row
    holds as many whole spacings as fit and the remainder is centred (ADR 0024 open q7). An
    inclined row is placed on an exact lattice (ADR 0032). Every bar gets a fresh point; the
    committed op records them in `bar_ids` and `bar_point_ids`.
    """

    start_x_mm: float
    start_y_mm: float
    end_x_mm: float
    end_y_mm: float
    designation: str
    count: int | None = None
    spacing_mm: float | None = None
    bar_ids: tuple[EntityId, ...] = ()
    bar_point_ids: tuple[EntityId, ...] = ()

    def __post_init__(self) -> None:
        for name in ("start_x_mm", "start_y_mm", "end_x_mm", "end_y_mm"):
            require_finite(name, getattr(self, name))
        require_designation_name(self.designation)
        _require_count_or_spacing(self.count, self.spacing_mm)
        _require_recorded(self.bar_ids, self.bar_point_ids)


@dataclass(frozen=True, slots=True)
class AddBarsAlongEdge:
    """Bars along one edge of a face's bar-centre ring (its cover guide), corners included.

    Edge i runs from face vertex i to i + 1, inset by `cover + tie + bar / 2`. By `count`
    the edge is split evenly; by `spacing_mm` it takes the fewest equal intervals no longer
    than that. A position within 1 mm of an existing bar is skipped, so a corner bar the
    neighbouring edge placed is not doubled. Refused when the face has no cover guide.
    """

    face_id: EntityId
    edge_index: int
    designation: str
    count: int | None = None
    spacing_mm: float | None = None
    bar_ids: tuple[EntityId, ...] = ()
    bar_point_ids: tuple[EntityId, ...] = ()

    def __post_init__(self) -> None:
        if isinstance(self.edge_index, bool) or self.edge_index < 0:
            raise DocumentError(f"edge_index must be 0 or more, got {self.edge_index!r}")
        require_designation_name(self.designation)
        _require_count_or_spacing(self.count, self.spacing_mm)
        _require_recorded(self.bar_ids, self.bar_point_ids)


SectionOp = (
    AddConcreteFace
    | AddBar
    | AddHoop
    | AddCrosstie
    | SetBarSize
    | SetMaterial
    | SetTransverse
    | SetTieBars
    | AddSectionOutline
    | AddWallChain
    | AddWallLeg
    | SetLegReinforcement
    | SetCover
    | AddBarRow
    | AddBarsAlongEdge
    | AddSectionFace
    | AddFaceHole
    | AddSteelShape
    | AddCircularTie
    | AddBarsOnCircle
)
SECTION_OPS = (
    AddConcreteFace,
    AddBar,
    AddHoop,
    AddCrosstie,
    SetBarSize,
    SetMaterial,
    SetTransverse,
    SetTieBars,
    AddSectionOutline,
    AddWallChain,
    AddWallLeg,
    SetLegReinforcement,
    SetCover,
    AddBarRow,
    AddBarsAlongEdge,
    AddSectionFace,
    AddFaceHole,
    AddSteelShape,
    AddCircularTie,
    AddBarsOnCircle,
)
