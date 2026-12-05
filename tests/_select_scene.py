"""The scene the pick filter and query tests read (ADR 0043 Errata 7, Proposed (prototype)).

`tests/fixtures/section_select/scene.json` is this document's `scene_payload`, written by
`python tests/_select_scene.py` and checked by `test_select_scene_fixture.py`, so the client's
node tests read what apeCAD really says: a `rect_column` v1 of 3 x 3 Ø20 bars (four corner bars
in the hoop, four intermediate ones, two crossties), a free Ø16 bar named "A706" and a free
Ø16 bar with the section's default steel beside it, and a straight 2000 x 200 wall (one face, one
leg) with two Ø12 bars inside the leg, both web bars.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from apeCAD.document import Document
from apeCAD.geometry import XYZ
from apeCAD.ops.base import PointAt
from apeCAD.ops.section import SetMaterial
from apeCAD.scratchpad.payload import scene_payload

sys.path.insert(0, str(Path(__file__).parent))
from _section_fixtures_v2 import RECT_COLUMN_PARAMS  # noqa: E402

FIXTURE = Path(__file__).parent / "fixtures" / "section_select" / "scene.json"


def select_document() -> Document:
    doc = Document()
    doc.add_section_template("rect_column", RECT_COLUMN_PARAMS, template_version=1)
    named = doc.add_bar(600.0, 100.0, "Ø16").entity_id
    doc.add_bar(700.0, 100.0, "Ø16")
    doc.apply(SetMaterial(entity_ids=(named,), material="A706"))
    axis = [PointAt(XYZ(0.0, 1000.0, 0.0)), PointAt(XYZ(2000.0, 1000.0, 0.0))]
    doc.add_wall_chain(axis, 200.0, "C25")
    doc.add_bar(100.0, 1000.0, "Ø12")
    doc.add_bar(1900.0, 1000.0, "Ø12")
    return doc


def select_scene() -> str:
    return json.dumps(scene_payload(select_document()), indent=1, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    FIXTURE.write_text(select_scene(), encoding="utf-8", newline="\n")
