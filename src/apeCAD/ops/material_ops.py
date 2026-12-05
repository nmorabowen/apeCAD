"""Material ops (ADR 0043 Errata 8, Proposed (prototype), additive): one-step material edits.

- `ClearBarMaterial{entity_ids}` puts bars back to the consumer's default steel (`Bar.material`
  None, as a bar drawn without a material). `SetMaterial` keeps its schema: it takes a name.
- `SetTemplateMaterial{template_id, param, material}` sets one material param of a section
  template (`material`, `bar_material` or `steel_material`) and writes the new names into its
  children in place: the template, its children and their ids survive, so laws aimed at its
  core or cover keep their target. `material` null removes an optional param
  (`bar_material`); a required one is refused by the template's own expansion.

The codec is `ops.material_codec`; `apeCAD.ops` asks it, as it asks the template and
annotation codecs.
"""

from __future__ import annotations

from dataclasses import dataclass

from apeCAD.entities import EntityId
from apeCAD.errors import DocumentError

TEMPLATE_MATERIAL_PARAMS = ("material", "bar_material", "steel_material")
"""The template params that name a material: the concrete (or a CFT's core), the bars' steel,
and a CFT tube's steel."""


def _require_targets(entity_ids: tuple[EntityId, ...], op: str) -> None:
    if not entity_ids:
        raise DocumentError(f"{op} needs at least one entity id")
    if len(set(entity_ids)) != len(entity_ids):
        raise DocumentError(f"{op} names an entity twice: {list(entity_ids)}")


@dataclass(frozen=True, slots=True)
class ClearBarMaterial:
    """Bars back to the section's default bar steel: their material becomes None."""

    entity_ids: tuple[EntityId, ...]

    def __post_init__(self) -> None:
        _require_targets(self.entity_ids, "ClearBarMaterial")


@dataclass(frozen=True, slots=True)
class SetTemplateMaterial:
    """One material param of a section template, written into its children in place."""

    template_id: EntityId
    param: str
    material: str | None = None

    def __post_init__(self) -> None:
        if self.param not in TEMPLATE_MATERIAL_PARAMS:
            raise DocumentError(
                f"param must be one of {list(TEMPLATE_MATERIAL_PARAMS)}, got {self.param!r}"
            )
        if self.material is not None:
            stripped = self.material.strip()
            if not stripped:
                raise DocumentError("material must be a non-empty name, or null")
            object.__setattr__(self, "material", stripped)


MaterialOp = ClearBarMaterial | SetTemplateMaterial
MATERIAL_OPS = (ClearBarMaterial, SetTemplateMaterial)
