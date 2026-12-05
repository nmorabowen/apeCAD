"""Hook ticks on hoops (spec ape-design.md §3.2) and crosstie hooks as the section client draws
them (ACI 318-25 §25.3, §25.7.1.6): geometry and SVG grouping."""

from __future__ import annotations

import math
import xml.etree.ElementTree as ET

import pytest

from _section_fixtures import c_wall_crossties, rect_boundary_hoops
from apeCAD.document import Document
from apeCAD.entities import Bar, Crosstie, Entity, EntityId, Point
from apeCAD.geometry import XYZ
from apeCAD.render import render_svg
from apeCAD.render.drawable import Drawable
from apeCAD.render.section import section_drawable
from apeCAD.render.views import Vec3

SVG_NS = "{http://www.w3.org/2000/svg}"


def _entities(doc: Document) -> dict[EntityId, Entity]:
    return {i: doc.entity(i) for i in doc.entity_ids()}


def _centre(doc: Document, bar_id: EntityId) -> tuple[float, float]:
    bar = doc.entity(bar_id)
    assert isinstance(bar, Bar)
    point = doc.entity(bar.point_id)
    assert isinstance(point, Point)
    return point.xyz_mm.x_mm, point.xyz_mm.y_mm


def _direction(a: Vec3 | tuple[float, float], b: Vec3 | tuple[float, float]) -> tuple[
    float, float
]:
    dx, dy = b[0] - a[0], b[1] - a[1]
    length = math.hypot(dx, dy)
    return dx / length, dy / length


def _angle_deg(u: tuple[float, float], v: tuple[float, float]) -> float:
    dot = max(-1.0, min(1.0, u[0] * v[0] + u[1] * v[1]))
    return math.degrees(math.acos(dot))


def _offset(centre: tuple[float, float], start: Vec3, along: tuple[float, float]) -> float:
    """Distance from `centre` to the line through `start` along `along`."""
    rx, ry = centre[0] - start[0], centre[1] - start[1]
    return abs(rx * along[1] - ry * along[0])


def _drawable(doc: Document, entity_id: EntityId) -> Drawable:
    entity = doc.entity(entity_id)
    d = section_drawable(_entities(doc), entity, None)  # pyright: ignore[reportArgumentType]
    assert d is not None
    return d


def _tie_drawable(**fields: object) -> Drawable:
    """A crosstie from (0, 0), a Ø16 bar, to (300, 0), a Ø20 bar, Ø10, with `fields`."""
    entities: dict[EntityId, Entity] = {
        1: Point(1, XYZ(0.0, 0.0, 0.0)),
        2: Point(2, XYZ(300.0, 0.0, 0.0)),
        3: Bar(3, 1, "Ø16", 16.0),
        4: Bar(4, 2, "Ø20", 20.0),
    }
    tie = Crosstie(5, 3, 4, "Ø10", 10.0, 150.0, **fields)  # pyright: ignore[reportArgumentType]
    d = section_drawable(entities, tie, None)
    assert d is not None
    return d


def _bend_deg(hook: tuple[Vec3, ...], arriving: tuple[float, float]) -> float:
    return _angle_deg(arriving, _direction(hook[-2], hook[-1]))


def test_a_crosstie_draws_the_hooks_the_section_client_draws() -> None:
    """The same points as `crosstie-hooks.js::crosstiePath` for this tie (node, 2026-12-04)."""
    d = _tie_drawable(hooks="135-90", hook_90_end="A", extension_135_mm=100.0)
    (run, _), (hook_a, _), (hook_b, _) = d.paths
    assert [p[:2] for p in run] == [pytest.approx((12.0, 25.0)), pytest.approx((290.0, 25.0))]
    assert hook_a[-1][:2] == pytest.approx((-13.0, -60.0))
    assert hook_b[-1][:2] == pytest.approx((236.96699141100896, -88.38834764831844))


def test_the_90_degree_hook_is_at_the_end_the_tie_names() -> None:
    for end, bends in (("A", [90.0, 135.0]), ("B", [135.0, 90.0]), (None, [135.0, 90.0])):
        d = _tie_drawable(hooks="135-90", hook_90_end=end)
        (run, _), (hook_a, _), (hook_b, _) = d.paths
        got = [
            _bend_deg(hook_a, _direction(run[1], run[0])),
            _bend_deg(hook_b, _direction(run[0], run[1])),
        ]
        assert got == [pytest.approx(b) for b in bends], end


def test_hook_tails_follow_the_code_defaults_and_the_tie_own_fields() -> None:
    (_, (a, _), (b, _)) = _tie_drawable(hooks="135-90").paths
    assert math.dist(a[-2], a[-1]) == pytest.approx(75.0)  # 135°: max(6 db, 75 mm)
    assert math.dist(b[-2], b[-1]) == pytest.approx(60.0)  # 90°: 6 db
    (_, (a, _), _) = _tie_drawable(extension_135_mm=120.0, bend_diameter_mm=80.0).paths
    assert math.dist(a[-2], a[-1]) == pytest.approx(120.0)
    # The bend's centreline radius is ri + db / 2, ri = max(bend / 2, bar radius) = 40.
    assert math.dist(a[0], a[6]) == pytest.approx(2 * 45.0 * math.sin(math.radians(135.0 / 4)))


def test_a_135_135_crosstie_draws_two_135_hooks() -> None:
    doc = c_wall_crossties()
    left, right = doc.crossties()[0].bar_a_id, doc.crossties()[0].bar_b_id
    tie = doc.add_crosstie(left, right, "Ø12", 100.0)
    d = _drawable(doc, tie.entity_id)
    (run, _), (hook_a, _), (hook_b, _) = d.paths
    bends = [
        _bend_deg(hook_a, _direction(run[1], run[0])),
        _bend_deg(hook_b, _direction(run[0], run[1])),
    ]
    assert bends == [pytest.approx(135.0), pytest.approx(135.0)]


def test_hoop_draws_two_135_ticks_at_its_closing_corner() -> None:
    doc = rect_boundary_hoops()
    for hoop in doc.hoops():
        d = _drawable(doc, hoop.entity_id)
        ring, closed = d.paths[0]
        assert closed
        assert len(d.paths) == 3
        corner = _centre(doc, hoop.bar_ids[0])
        last, second = _centre(doc, hoop.bar_ids[-1]), _centre(doc, hoop.bar_ids[1])
        radius = 16.0 / 2.0 + hoop.diameter_mm / 2.0
        (s1, e1), _ = d.paths[1]
        (s2, e2), _ = d.paths[2]
        t1, t2 = _direction(s1, e1), _direction(s2, e2)
        # Each tail turns 135° from its leg: one arriving along the last edge, the other
        # leaving along the first edge, traced backwards.
        assert _angle_deg(_direction(last, corner), t1) == pytest.approx(135.0)
        assert _angle_deg(_direction(second, corner), t2) == pytest.approx(135.0)
        for start, end, tail in ((s1, e1, t1), (s2, e2, t2)):
            assert math.dist(start, end) == pytest.approx(6.0 * hoop.diameter_mm)
            assert _offset(corner, start, tail) == pytest.approx(radius)
            assert _inside(end[:2], [p[:2] for p in ring])  # into the core
        # On either side of the bar, not on top of each other.
        assert math.dist(s1, s2) == pytest.approx(2.0 * radius)


def _inside(point: tuple[float, ...], ring: list[tuple[float, ...]]) -> bool:
    x, y = point
    inside = False
    for i, (ax, ay) in enumerate(ring):
        bx, by = ring[i - 1]
        if (ay > y) != (by > y) and x < ax + (y - ay) * (bx - ax) / (by - ay):
            inside = not inside
    return inside


def test_ticks_draw_in_their_entity_group_with_its_pen() -> None:
    doc = c_wall_crossties()
    root = ET.fromstring(render_svg(doc, view="top", annotate=False).svg)
    for layer, count in (("hoop", len(doc.hoops())), ("crosstie", len(doc.crossties()))):
        groups = [g for g in root.iter(f"{SVG_NS}g") if g.get("class") == layer]
        assert len(groups) == 1
        members = [g for g in groups[0] if g.get("data-id")]
        assert len(members) == count
        # The entity's own path, then its two ticks, under the layer's one stroke.
        assert all(len(list(g)) == 3 for g in members)
        assert all(p.get("stroke") is None for g in members for p in g)
