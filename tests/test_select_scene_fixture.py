"""The node tests of the pick filter and query read apeCAD's own scene (ADR 0043 Errata 7)."""

from __future__ import annotations

from _select_scene import FIXTURE, select_scene


def test_the_select_scene_fixture_is_what_apecad_says() -> None:
    assert FIXTURE.read_text(encoding="utf-8") == select_scene(), (
        "regenerate it: python tests/_select_scene.py"
    )
