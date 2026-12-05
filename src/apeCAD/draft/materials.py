"""Handlers of the material ops (ADR 0043 Errata 8, Proposed (prototype), `ops.material_ops`).

- `clear_bar_material`: bars back to the default bar steel (`material` None). A template's
  bar is refused by the template lock (`dispatch.apply_op`), as any other edit of a child:
  a whole template takes `SetTemplateMaterial` with `bar_material` null instead.
- `set_template_material`: the template's params with one material param set (or an optional
  one removed), expanded again. The new plan must draw exactly what the old one drew but for
  material names (it always does: a material param places nothing); each face and bar child
  then takes its new name in place. Ids, the template and its lock survive, so the handler
  checks the lock's rule itself and `dispatch` does not run the op-agnostic check on it.
"""

from __future__ import annotations

from dataclasses import replace

from apeCAD.draft.state import DraftState
from apeCAD.draft.templates import require_template
from apeCAD.entities import Bar, SectionFace
from apeCAD.errors import DocumentError
from apeCAD.ops.material_ops import ClearBarMaterial, SetTemplateMaterial
from apeCAD.ops.templates import freeze_params, thaw_params
from apeCAD.section.templates import expand
from apeCAD.section.templates.plan import Plan


def clear_bar_material(state: DraftState, op: ClearBarMaterial) -> ClearBarMaterial:
    """Every named entity must be a bar; each one's material becomes None."""
    bars = [state.require_bar(entity_id) for entity_id in op.entity_ids]  # refuse first
    for bar in bars:
        if bar.material is not None:
            state.entities[bar.entity_id] = replace(bar, material=None)
    return op


def _shape(plan: Plan) -> tuple[object, ...]:
    """What a plan draws, with every material name left out."""
    return (
        tuple(replace(face, material=None) for face in plan.faces),
        tuple(replace(bar, material=None) for bar in plan.bars),
        plan.hoops,
        plan.crossties,
        plan.circular_ties,
        plan.cover_guides,
    )


def set_template_material(state: DraftState, op: SetTemplateMaterial) -> SetTemplateMaterial:
    template = require_template(state, op.template_id)
    params = dict(_thawed(template.params))
    if op.material is None:
        params.pop(op.param, None)
    else:
        params[op.param] = op.material
    old = expand(template.template, template.params, template.template_version)
    new = expand(template.template, params, template.template_version)  # refuses a bad param
    if _shape(old) != _shape(new):  # pragma: no cover - a material param places nothing
        raise DocumentError(
            f"section template {template.entity_id} would draw other entities with "
            f"{op.param} changed; edit the template instead"
        )
    faces = [c for c in template.child_ids if isinstance(state.entities.get(c), SectionFace)]
    bars = [c for c in template.child_ids if isinstance(state.entities.get(c), Bar)]
    if len(faces) != len(new.faces) or len(bars) != len(new.bars):
        raise DocumentError(  # pragma: no cover - the lock keeps children as drawn
            f"section template {template.entity_id} no longer holds the children its plan draws"
        )
    for child_id, planned in zip(faces, new.faces, strict=True):
        face = state.entities[child_id]
        assert isinstance(face, SectionFace)
        if face.material != planned.material:
            state.entities[child_id] = replace(face, material=planned.material)
    for child_id, planned_bar in zip(bars, new.bars, strict=True):
        bar = state.entities[child_id]
        assert isinstance(bar, Bar)
        if bar.material != planned_bar.material:
            state.entities[child_id] = replace(bar, material=planned_bar.material)
    state.entities[template.entity_id] = replace(
        template, params=freeze_params(params, "template_params")
    )
    return op


def _thawed(params: object) -> dict[str, object]:
    thawed = thaw_params(params)
    assert isinstance(thawed, dict)
    return thawed  # pyright: ignore[reportUnknownVariableType]
