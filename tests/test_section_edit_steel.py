"""Editing a bar's steel and a circular tie (ADR 0043 Errata 6, additive).

Oracles: `SetMaterial` names a bar's steel as it names a face's material (before, a bar id was
refused); `SetTransverse` sets a circular tie's size (its diameter is the designation's,
ADR 0024 P12) and its pitch from `spacing_mm`, keeps what it is not given, refuses hooks; each
edit round-trips through JSON and undoes.
"""

from __future__ import annotations

import pytest

from apeCAD import XYZ, Document, DocumentError
from apeCAD.catalog import apply
from apeCAD.ops import PointAt


def _column() -> Document:
    doc = Document()
    doc.add_section_face("concrete", "H30", center_id=PointAt(XYZ(0.0, 0.0, 0.0)), radius_mm=300.0)
    doc.add_bars_on_circle((0.0, 0.0), 240.0, 4, "Ø20")
    doc.add_circular_tie("spiral", 1, 255.0, "Ø10", 75.0)
    return doc


def test_set_material_names_a_bars_steel() -> None:
    doc = _column()
    bar_ids = [b.entity_id for b in doc.bars()][:2]
    apply(doc, "SetMaterial", {"entity_ids": bar_ids, "material": "A630-420H"})
    assert [b.material for b in doc.bars()] == ["A630-420H", "A630-420H", None, None]
    assert Document.from_json(doc.to_json()).bars() == doc.bars()
    doc.undo()
    assert all(b.material is None for b in doc.bars())


def test_set_transverse_sizes_and_spaces_a_circular_tie() -> None:
    doc = _column()
    tie = doc.circular_ties()[0]
    apply(doc, "SetTransverse", {"entity_ids": [tie.entity_id], "designation": "Ø12"})
    after = doc.circular_ties()[0]
    assert (after.designation, after.diameter_mm, after.pitch_mm) == ("Ø12", 12.0, 75.0)
    apply(doc, "SetTransverse", {"entity_ids": [tie.entity_id], "spacing_mm": 60})
    after = doc.circular_ties()[0]
    assert (after.designation, after.pitch_mm, after.kind) == ("Ø12", 60.0, "spiral")
    assert Document.from_json(doc.to_json()).circular_ties() == doc.circular_ties()
    doc.undo()
    assert doc.circular_ties()[0].pitch_mm == 75.0


def test_a_circular_tie_takes_no_hooks() -> None:
    doc = _column()
    tie = doc.circular_ties()[0]
    with pytest.raises(DocumentError, match="takes no hooks"):
        apply(doc, "SetTransverse", {"entity_ids": [tie.entity_id], "hooks": "135"})
    assert doc.circular_ties()[0] == tie


def test_set_transverse_still_refuses_a_bar() -> None:
    doc = _column()
    bar = doc.bars()[0]
    with pytest.raises(DocumentError, match="not a hoop, a crosstie or a circular tie"):
        apply(doc, "SetTransverse", {"entity_ids": [bar.entity_id], "spacing_mm": 100})
