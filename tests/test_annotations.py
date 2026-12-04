"""Annotations (ADR 0044, Proposed (prototype)): construction lines and dimensions are document
entities on the Construction layer, outside the section-draft `section` block.

The oracle (apeSection's TARGET invariant 5): adding, moving or deleting an annotation never
changes the `section` block, its lint, the seed, and so never a run hash.
"""

from __future__ import annotations

import json

import pytest

from apeCAD import catalog
from apeCAD.annotations import linear_axis, measure
from apeCAD.document import Document
from apeCAD.errors import DocumentError
from apeCAD.geometry import XYZ
from apeCAD.ops import PointAt
from apeCAD.render.api import RenderArgumentError, render_svg
from apeCAD.scratchpad.payload import scene_payload
from apeCAD.scratchpad.transport import handle
from apeCAD.section_draft import document_from_draft, section_draft, section_seed


def _column() -> Document:
    doc = Document()
    ring = [PointAt(XYZ(x, y, 0.0)) for x, y in ((0, 0), (400, 0), (400, 600), (0, 600))]
    doc.add_section_outline(ring, "H30")
    for x, y in ((60, 60), (340, 60), (340, 540), (60, 540)):
        doc.add_bar(float(x), float(y), "Ø20")
    return doc


def _frozen(doc: Document) -> tuple[str, str, str]:
    draft = section_draft(doc, version=2, commit=None)
    seed = section_seed(doc, version=2)
    return (
        json.dumps(draft["section"], sort_keys=True),
        json.dumps(draft["warnings"], sort_keys=True),
        json.dumps(seed, sort_keys=True),
    )


def _bars(doc: Document) -> list[int]:
    return [b.entity_id for b in doc.bars()]


def test_annotations_never_touch_the_section_block_lint_or_seed() -> None:
    doc = _column()
    before = _frozen(doc)
    bar_a, bar_b = _bars(doc)[:2]
    line = doc.add_construction_line("horizontal", (0.0, 300.0))
    dim = doc.add_dimension(
        "linear", (0.0, 0.0), (0.0, 0.0), (200.0, -80.0), anchor_a_id=bar_a, anchor_b_id=bar_b
    )
    assert _frozen(doc) == before
    doc.translate([line.entity_id, dim.entity_id], 15.0, 5.0)
    doc.rotate([line.entity_id], 0.0, 0.0, 30.0)
    doc.array_linear([dim.entity_id], 0.0, -50.0, copies=2)
    assert _frozen(doc) == before
    doc.delete([line.entity_id, dim.entity_id])
    assert _frozen(doc) == before
    # The reopened draft reads the same section; the annotations replay from its log.
    again, warnings = document_from_draft(section_draft(doc, version=2, commit=None))
    assert warnings == [] and len(again.dimensions()) == 2


def test_a_scene_without_annotations_has_no_annotation_keys() -> None:
    doc = _column()
    scene = scene_payload(doc)
    assert "construction_lines" not in scene and "dimensions" not in scene
    doc.add_construction_line("vertical", (200.0, 0.0))
    scene = scene_payload(doc)
    assert scene["construction_lines"] == [
        {
            "entity_id": max(doc.entity_ids()),
            "through_mm": [200.0, 0.0],
            "angle_deg": 90.0,
            "label": None,
        }
    ]
    assert "dimensions" not in scene


def test_an_anchored_dimension_follows_its_bar_and_keeps_its_end_when_the_bar_goes() -> None:
    doc = _column()
    bar_a, bar_b = _bars(doc)[:2]
    dim = doc.add_dimension(
        "aligned", (0.0, 0.0), (0.0, 0.0), (200.0, -50.0), anchor_a_id=bar_a, anchor_b_id=bar_b
    )
    assert dim.a_mm == (60.0, 60.0) and dim.b_mm == (340.0, 60.0)
    doc.translate([bar_b], 100.0, 0.0)
    item = scene_payload(doc)["dimensions"][0]  # type: ignore[index]
    assert item["b_mm"] == [440.0, 60.0] and item["value_mm"] == pytest.approx(380.0)
    doc.delete([bar_b])
    (kept,) = doc.dimensions()
    assert kept.anchor_b_id is None and kept.b_mm == (440.0, 60.0) and kept.anchor_a_id == bar_a
    doc.undo()
    assert doc.dimensions()[0].anchor_b_id == bar_b


def test_construction_line_kinds() -> None:
    doc = _column()
    two = doc.add_construction_line("two_point", (0.0, 0.0), to_mm=(100.0, 100.0))
    assert two.angle_deg == pytest.approx(45.0)
    ang = doc.add_construction_line("angle", (0.0, 0.0), angle_deg=200.0)
    assert ang.angle_deg == pytest.approx(20.0)
    off = doc.add_construction_line(
        "offset",
        (0.0, 500.0),
        from_line_id=doc.add_construction_line("horizontal", (0.0, 100.0)).entity_id,
        distance_mm=40.0,
    )
    assert off.through_mm == pytest.approx((0.0, 140.0)) and off.angle_deg == 0.0
    edge = doc.add_construction_line(
        "offset", (-10.0, 0.0), edge_mm=((0.0, 0.0), (0.0, 600.0)), distance_mm=25.0
    )
    assert edge.through_mm[0] == pytest.approx(-25.0) and edge.angle_deg == pytest.approx(90.0)
    through = doc.add_construction_line("offset", (0.0, 75.0), edge_mm=((0.0, 0.0), (400.0, 0.0)))
    assert through.through_mm == pytest.approx((0.0, 75.0))
    with pytest.raises(DocumentError):
        doc.add_construction_line("offset", (0.0, 0.0), from_line_id=_bars(doc)[0], distance_mm=5.0)
    with pytest.raises(DocumentError):
        doc.add_construction_line("two_point", (1.0, 1.0), to_mm=(1.0, 1.0))


def test_dimension_rules() -> None:
    assert linear_axis((0, 0), (400, 30), (200, -80)) == "x"
    assert linear_axis((0, 0), (400, 300), (500, 100)) == "y"
    assert measure("linear", (0, 0), (400, 30), "x") == 400
    assert measure("diameter", (0, 0), (3, 4), None) == 10
    doc = _column()
    with pytest.raises(DocumentError):
        doc.add_dimension("aligned", (1.0, 1.0), (1.0, 1.0), (0.0, 0.0))
    with pytest.raises(DocumentError):
        doc.add_dimension("radius", (0.0, 0.0), (1.0, 1.0), (0.0, 0.0), axis="x")
    with pytest.raises(DocumentError):
        doc.add_dimension(
            "aligned", (0.0, 0.0), (1.0, 1.0), (0.0, 0.0), anchor_a_id=1 + max(doc.entity_ids()) + 5
        )


def test_mirror_and_undo_of_annotations_round_trip() -> None:
    doc = _column()
    line = doc.add_construction_line("angle", (0.0, 0.0), angle_deg=30.0)
    dim = doc.add_dimension("linear", (0.0, 0.0), (400.0, 0.0), (200.0, -80.0))
    text = doc.to_json()
    doc.mirror([line.entity_id, dim.entity_id], 0.0, 0.0, 0.0, 100.0)
    (moved,) = doc.construction_lines()
    assert moved.angle_deg == pytest.approx(150.0)
    assert doc.dimensions()[0].b_mm == pytest.approx((-400.0, 0.0))
    doc.undo()
    assert doc.to_json() == text
    assert Document.from_json(doc.to_json()).construction_lines() == doc.construction_lines()


def test_one_transaction_of_annotation_ops_is_one_undo() -> None:
    doc = _column()
    count = len(doc.entity_ids())
    catalog.apply_all(
        doc,
        [
            {"op": "AddConstructionLine", "kind": "vertical", "point_mm": [200, 0]},
            {
                "op": "AddDimension",
                "kind": "linear",
                "a_mm": [0, 0],
                "b_mm": [400, 0],
                "at_mm": [200, -80],
                "anchor_a_id": None,
            },
        ],
        "Drawing aids",
    )
    assert len(doc.entity_ids()) == count + 2
    doc.undo()
    assert len(doc.entity_ids()) == count


def test_render_draws_the_construction_layer_and_nothing_without_it() -> None:
    doc = _column()
    plain = render_svg(doc, view="top").svg
    assert 'class="construction"' not in plain
    doc.add_construction_line("horizontal", (0.0, 300.0))
    doc.add_dimension("linear", (0.0, 0.0), (400.0, 0.0), (200.0, -80.0))
    drawn = render_svg(doc, view="top").svg
    assert 'class="construction"' in drawn and "400 mm" in drawn and "stroke-dasharray" in drawn
    dims = render_svg(doc, view="top", annotations="dimensions", length_unit="cm").svg
    assert "40 cm" in dims and 'stroke-dasharray="10 4 2 4"' not in dims
    assert render_svg(doc, view="top", annotations="none").svg == plain
    with pytest.raises(RenderArgumentError):
        render_svg(doc, view="top", annotations="some")


def test_transport_scene_carries_annotations_only_when_there_are_some() -> None:
    doc = _column()
    state = {"document": doc.to_dict(), "redo": []}
    plain = handle({"transport_version": 1, "action": "scene", **state})
    assert plain["ok"] and "dimensions" not in plain["scene"]  # type: ignore[operator]
    applied = handle(
        {
            "transport_version": 2,
            "action": "apply",
            "ops": [
                {
                    "op": "AddDimension",
                    "kind": "aligned",
                    "a_mm": [0, 0],
                    "b_mm": [400, 0],
                    "at_mm": [200, -60],
                }
            ],
            "label": "Aligned dimension",
            **state,
        }
    )
    assert applied["ok"], applied
    assert applied["scene"]["dimensions"][0]["value_mm"] == pytest.approx(400.0)  # type: ignore[index]


def test_the_render_tool_takes_the_construction_layer_and_its_unit() -> None:
    from apeCAD.agent.session import Session
    from apeCAD.agent.tools import render

    doc = _column()
    doc.add_dimension("linear", (0.0, 0.0), (400.0, 0.0), (200.0, -80.0))
    out = render(Session(doc), view="top", annotations="dimensions", length_unit="m")
    assert out["ok"] and "0.4 m" in str(out["svg"]) and "warnings" not in out
    refused = render(Session(doc), view="top", length_unit="ft")
    assert not refused["ok"]
