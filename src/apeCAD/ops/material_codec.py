"""JSON codec for the material ops (ADR 0043 Errata 8, `ops.material_ops`)."""

from __future__ import annotations

from apeCAD.ops.material_ops import ClearBarMaterial, MaterialOp, SetTemplateMaterial
from apeCAD.ops.values import as_entity_id, as_id_tuple, as_str


def material_op_to_dict(op: MaterialOp) -> dict[str, object]:
    if isinstance(op, ClearBarMaterial):
        return {"op": "ClearBarMaterial", "entity_ids": list(op.entity_ids)}
    return {
        "op": "SetTemplateMaterial",
        "template_id": op.template_id,
        "param": op.param,
        "material": op.material,
    }


def parse_material_op(kind: object, payload: dict[str, object]) -> MaterialOp | None:
    """The material op `payload` names, or None when `kind` is not one."""
    if kind == "ClearBarMaterial":
        return ClearBarMaterial(entity_ids=as_id_tuple("entity_ids", payload["entity_ids"]))
    if kind == "SetTemplateMaterial":
        material = payload.get("material")
        return SetTemplateMaterial(
            template_id=as_entity_id("template_id", payload["template_id"]),
            param=as_str("param", payload["param"]),
            material=None if material is None else as_str("material", material),
        )
    return None
