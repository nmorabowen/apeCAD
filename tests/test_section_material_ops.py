"""The material ops (ADR 0043 Errata 8, Proposed (prototype), additive).

Oracles:
- `ClearBarMaterial` puts named bars back to None; the draft then equals a never-named twin's
  (same `section` block and hash); a non-bar is refused and nothing changes; it undoes.
- `SetTemplateMaterial` renames a template's children in place: every child id and the
  template id survive, the params gain (or lose) the param, the drawing equals a template
  added with that param from the start, the lock still holds afterwards, and it round-trips
  through JSON, replays and undoes. A param the template does not take is refused.
"""

from __future__ import annotations

import pytest

from apeCAD import XYZ, Document, DocumentError
from apeCAD.catalog import apply
from apeCAD.errors import TemplateLockedError
from apeCAD.ops import PointAt, op_from_dict, op_to_dict
from apeCAD.section_draft import section_draft

_RECT = {
    "material": "C28", "b": 400, "h": 400, "center_mm": [0, 0], "cover": 40, "nx": 3,
    "ny": 3, "bar": "Ø20", "tie": "Ø10", "tie_spacing": 150, "crossties": "all",
}  # fmt: skip


def _free() -> Document:
    doc = Document()
    doc.add_section_face("concrete", "H30", center_id=PointAt(XYZ(0.0, 0.0, 0.0)), radius_mm=300.0)
    doc.add_bars_on_circle((0.0, 0.0), 240.0, 4, "Ø20")
    return doc


def _section_block(doc: Document) -> object:
    return section_draft(doc, version=2)["section"]


def test_clear_bar_material_matches_a_never_named_twin() -> None:
    twin = _free()
    doc = _free()
    ids = [b.entity_id for b in doc.bars()]
    apply(doc, "SetMaterial", {"entity_ids": ids[:2], "material": "A706-60"})
    assert _section_block(doc) != _section_block(twin)
    apply(doc, "ClearBarMaterial", {"entity_ids": ids[:2]})
    assert all(b.material is None for b in doc.bars())
    assert _section_block(doc) == _section_block(twin)
    assert Document.from_json(doc.to_json()).bars() == doc.bars()
    doc.undo()
    assert [b.material for b in doc.bars()][:2] == ["A706-60", "A706-60"]


def test_clear_bar_material_refuses_a_face_and_changes_nothing() -> None:
    doc = _free()
    bar = doc.bars()[0]
    apply(doc, "SetMaterial", {"entity_ids": [bar.entity_id], "material": "A706-60"})
    face_id = doc.section_faces()[0].entity_id
    with pytest.raises(DocumentError, match="is not a bar"):
        apply(doc, "ClearBarMaterial", {"entity_ids": [bar.entity_id, face_id]})
    assert doc.bars()[0].material == "A706-60"


def test_clear_bar_material_is_refused_on_a_template_bar() -> None:
    doc = Document()
    doc.add_section_template("rect_column", {**_RECT, "bar_material": "A706-60"})
    bar = doc.bars()[0]
    with pytest.raises(TemplateLockedError):
        apply(doc, "ClearBarMaterial", {"entity_ids": [bar.entity_id]})


def _ids(doc: Document) -> list[int]:
    return sorted(doc.entity_ids())


@pytest.mark.parametrize(
    ("param", "material", "field"),
    [("bar_material", "A706-60", "bars"), ("material", "C35", "faces")],
)
def test_set_template_material_keeps_every_id(param: str, material: str, field: str) -> None:
    doc = Document()
    template = doc.add_section_template("rect_column", _RECT)
    before_ids = _ids(doc)
    doc.set_template_material(template.entity_id, param, material)
    assert _ids(doc) == before_ids
    after = doc.section_templates()[0]
    assert after.child_ids == template.child_ids
    assert after.params[param] == material
    twin = Document()
    twin.add_section_template("rect_column", {**_RECT, param: material})
    assert _section_block(doc) == _section_block(twin)
    if field == "bars":
        assert {b.material for b in doc.bars()} == {material}
    else:
        assert {f.material for f in doc.section_faces()} == {material}
    replayed = Document.from_json(doc.to_json())
    assert (replayed.bars(), replayed.section_faces()) == (doc.bars(), doc.section_faces())
    assert replayed.section_templates() == doc.section_templates()
    doc.undo()
    assert doc.section_templates()[0].params == template.params


def test_set_template_material_null_removes_bar_material() -> None:
    doc = Document()
    template = doc.add_section_template("rect_column", {**_RECT, "bar_material": "A706-60"})
    doc.set_template_material(template.entity_id, "bar_material", None)
    assert "bar_material" not in doc.section_templates()[0].params
    assert all(b.material is None for b in doc.bars())
    twin = Document()
    twin.add_section_template("rect_column", _RECT)
    assert _section_block(doc) == _section_block(twin)


def test_the_lock_holds_after_a_template_material() -> None:
    doc = Document()
    template = doc.add_section_template("rect_column", _RECT)
    doc.set_template_material(template.entity_id, "bar_material", "A706-60")
    bar = doc.bars()[0]
    with pytest.raises(TemplateLockedError):
        apply(doc, "SetMaterial", {"entity_ids": [bar.entity_id], "material": "X"})


def test_set_template_material_refuses_a_param_the_template_lacks() -> None:
    doc = Document()
    template = doc.add_section_template("rect_column", _RECT)
    with pytest.raises(DocumentError):
        doc.set_template_material(template.entity_id, "steel_material", "A992")
    with pytest.raises(DocumentError):
        doc.set_template_material(template.entity_id, "material", None)
    assert doc.section_templates()[0] == template


def test_set_template_material_refuses_a_non_template() -> None:
    doc = _free()
    with pytest.raises(DocumentError, match="not a section template"):
        apply(doc, "SetTemplateMaterial", {"template_id": 1, "param": "material", "material": "X"})
    with pytest.raises(DocumentError, match="param must be one of"):
        op_from_dict({"op": "SetTemplateMaterial", "template_id": 1, "param": "colour"})


@pytest.mark.parametrize(
    "payload",
    [
        {"op": "ClearBarMaterial", "entity_ids": [3, 4]},
        {"op": "SetTemplateMaterial", "template_id": 1, "param": "bar_material", "material": None},
        {"op": "SetTemplateMaterial", "template_id": 1, "param": "material", "material": "C28"},
    ],
)
def test_the_codec_round_trips(payload: dict[str, object]) -> None:
    assert op_to_dict(op_from_dict(dict(payload))) == payload
