"""`{"$created": k}` references inside one transaction (ADR 0043 Errata 2, Proposed (prototype)):
a hoop or crosstie drawn by points places its corner bars and ties them in ONE transaction.

Oracles: the log records plain ids (a replay gives the same draft), one undo removes it all, a
bad reference is refused by name with `op_index` and changes nothing, and a transaction
without references is untouched.
"""

from __future__ import annotations

import pytest

from apeCAD import catalog
from apeCAD.document import Document
from apeCAD.errors import DocumentError
from apeCAD.scratchpad.transport import handle

Json = dict[str, object]


def _bar(x: float, y: float) -> Json:
    return {"op": "AddBar", "x_mm": x, "y_mm": y, "designation": "Ø20"}


def _hoop_by_points() -> list[Json]:
    corners = [_bar(-188, -188), _bar(188, -188), _bar(188, 188), _bar(-188, 188)]
    refs = [{"$created": k} for k in range(4)]
    return [*corners, {"op": "AddHoop", "bar_ids": refs, "designation": "Ø12", "spacing_mm": 100}]


def test_a_hoop_by_points_is_one_transaction_with_plain_ids() -> None:
    doc = Document()
    applied = catalog.apply_all(doc, _hoop_by_points(), "Hoop")
    bars = [a.created_id for a in applied[:4]]
    hoop = doc.hoops()[0]
    assert sorted(hoop.bar_ids) == sorted(bars)
    assert len(doc.transactions()) == 1
    assert "$created" not in doc.to_json()
    replayed = Document.from_dict(doc.to_dict())
    assert replayed.to_dict() == doc.to_dict()
    doc.undo()
    assert doc.ops() == ()


def test_a_crosstie_ties_an_existing_bar_and_a_new_one() -> None:
    doc = Document()
    first = catalog.apply_all(doc, [_bar(0, 0)])[0].created_id
    ops: list[Json] = [
        _bar(300, 0),
        {
            "op": "AddCrosstie",
            "bar_a_id": first,
            "bar_b_id": {"$created": 0},
            "designation": "Ø10",
            "spacing_mm": 100,
        },
    ]
    applied = catalog.apply_all(doc, ops, "Crosstie")
    tie = doc.crossties()[0]
    assert (tie.bar_a_id, tie.bar_b_id) == (first, applied[0].created_id)


@pytest.mark.parametrize(
    ("ref", "words"),
    [
        ({"$created": 4}, "must name an earlier op"),
        ({"$created": -1}, "must name an earlier op"),
        ({"$created": "0"}, "k an op index"),
        ({"$created": 0, "x": 1}, "k an op index"),
    ],
)
def test_a_bad_reference_is_refused_by_name_and_changes_nothing(ref: object, words: str) -> None:
    doc = Document()
    ops = _hoop_by_points()
    ops[4] = {**ops[4], "bar_ids": [{"$created": 0}, {"$created": 1}, ref]}
    with pytest.raises(DocumentError, match=words) as info:
        catalog.apply_all(doc, ops)
    assert info.value.op_index == 4
    assert doc.ops() == ()


def test_a_reference_to_an_op_that_creates_nothing_is_refused() -> None:
    doc = Document()
    bar = catalog.apply_all(doc, [_bar(0, 0)])[0].created_id
    ops: list[Json] = [
        {"op": "SetBarSize", "entity_ids": [bar], "designation": "Ø25"},
        {"op": "SetBarSize", "entity_ids": [{"$created": 0}], "designation": "Ø16"},
    ]
    with pytest.raises(DocumentError, match="creates no entity"):
        catalog.apply_all(doc, ops)


def test_transport_v2_takes_references_and_v1_never_sees_them() -> None:
    request: Json = {"transport_version": 2, "action": "apply", "ops": _hoop_by_points()}
    res = handle({**request, "label": "Hoop"})
    assert res["ok"] is True
    created = res["created_ids"]
    assert isinstance(created, list) and len(created) == 5
    scene = res["scene"]
    assert isinstance(scene, dict)
    assert len(scene["hoops"]) == 1 and len(scene["bars"]) == 4
    undone = handle({"transport_version": 2, "action": "undo", "document": res["document"]})
    assert undone["ok"] is True
    document = undone["document"]
    assert isinstance(document, dict) and document["ops"] == []
    # v1 applies one op: a reference there is not an id, refused by the op's own schema.
    hoop = _hoop_by_points()[4]
    v1 = handle({"action": "apply", "op": hoop})
    assert v1["ok"] is False and "transport_version" in v1
