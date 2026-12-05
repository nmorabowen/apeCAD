"""`regular_polygon_column` v1 (ADR 0040 Errata 25): a polygonal column by sides and width.

Oracles, by hand: a square (4 sides) of width 400 has its corners at (+-200, +-200); a regular
hexagon 600 across the flats has its bottom edge at y = -300 and its circumradius
300 / cos 30 deg; a rotation of 360 / sides draws the same ring; the bars and hoop are
polygon_column's for that ring, exactly; a ring too small for the inset is refused by `width`.
"""

from __future__ import annotations

import math

import pytest

from apeCAD import Document
from apeCAD.section.lint import lint_section_v2
from apeCAD.section.templates import TemplateParamError, expand
from apeCAD.section.templates.regular_polygon_column import ring_of

BASE: dict[str, object] = {
    "material": "C30", "cover": 40, "bar": "Ø20", "spacing_max": 150, "tie": "Ø10",
    "tie_spacing": 100,
}  # fmt: skip


def _ring(plan: object) -> tuple[tuple[float, float], ...]:
    return plan.faces[0].boundary.points_mm  # type: ignore[attr-defined]


def test_a_square_has_its_corners_at_half_the_width() -> None:
    plan = expand("regular_polygon_column", {**BASE, "sides": 4, "width": 400})
    assert sorted(_ring(plan)) == [
        (-200.0, -200.0),
        (-200.0, 200.0),
        (200.0, -200.0),
        (200.0, 200.0),
    ]


def test_a_hexagon_sits_on_its_bottom_flat_with_the_circumradius() -> None:
    ring = ring_of(6, 600.0, (0.0, 0.0), 0.0)
    radius = 300.0 / math.cos(math.pi / 6)
    assert all(math.isclose(math.hypot(x, y), radius, rel_tol=1e-12) for x, y in ring)
    bottom = [p for p in ring if math.isclose(p[1], -300.0, abs_tol=1e-9)]
    assert len(bottom) == 2 and math.isclose(
        abs(bottom[0][0] - bottom[1][0]), radius, rel_tol=1e-12
    )


def test_centre_and_a_full_step_of_rotation() -> None:
    moved = ring_of(8, 600.0, (1000.0, 500.0), 0.0)
    plain = ring_of(8, 600.0, (0.0, 0.0), 0.0)
    assert all(
        math.isclose(a[0] - b[0], 1000.0) and math.isclose(a[1] - b[1], 500.0)
        for a, b in zip(moved, plain, strict=True)
    )
    turned = ring_of(8, 600.0, (0.0, 0.0), 45.0)
    assert sorted(turned) == sorted(plain)


def test_the_plan_is_polygon_columns_for_that_ring() -> None:
    params = {**BASE, "sides": 8, "width": 600}
    plan = expand("regular_polygon_column", params)
    ring = [list(p) for p in ring_of(8, 600.0, (0.0, 0.0), 0.0)]
    twin = expand("polygon_column", {**BASE, "ring": ring}, 1)
    assert plan.bars == twin.bars and plan.hoops == twin.hoops and _ring(plan) == _ring(twin)
    doc = Document()
    doc.add_section_template("regular_polygon_column", params)
    assert len(doc.bars()) == len(plan.bars)


@pytest.mark.parametrize(
    ("change", "param"),
    [
        ({"sides": 2}, "sides"),
        ({"sides": 33}, "sides"),
        ({"width": 100}, "width"),
        ({"width": -5}, "width"),
        ({"rotation_deg": "x"}, "rotation_deg"),
        ({"ring": [[0, 0], [1, 0], [0, 1]]}, "ring"),
    ],
)
def test_faults_are_refused_by_the_param_that_made_them(
    change: dict[str, object], param: str
) -> None:
    with pytest.raises(TemplateParamError) as refused:
        expand("regular_polygon_column", {**BASE, "sides": 6, "width": 600, **change})
    assert refused.value.template == "regular_polygon_column" and refused.value.param == param


def test_a_hole_is_an_offset_from_the_centre_and_lints_clean() -> None:
    params = {
        **BASE,
        "sides": 8,
        "width": 800,
        "center_mm": [500, 500],
        "holes": [{"center_mm": [0, 0], "radius_mm": 100}],
    }
    doc = Document()
    doc.add_section_template("regular_polygon_column", params)
    face = expand("regular_polygon_column", params).faces[0]
    assert face.holes[0].center_mm == (500.0, 500.0)  # type: ignore[attr-defined]
    assert lint_section_v2({i: doc.entity(i) for i in doc.entity_ids()}) == ()
