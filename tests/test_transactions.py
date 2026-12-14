"""Log transactions and transport v2 (ADR 0026 Errata 3), `SetTieBars` and `Delete keep_parts`
(ADR 0029 Errata 1), the crosstie hook fields: all Proposed (prototype).

Oracles: twin replay (grouped and flat logs give one draft), undo restores the `section`
block's `section_sha256` and the log byte for byte, id diff (only the expected ids change), and
v1 answered byte for byte.
"""

from __future__ import annotations

import copy
import hashlib
import json
from typing import cast

import pytest

from _section_fixtures import rect_boundary_hoops
from apeCAD import catalog
from apeCAD.document import Document
from apeCAD.entities import Bar, Crosstie, Hoop
from apeCAD.errors import DocumentError
from apeCAD.ops import AddBar, Delete, SetTieBars, op_to_dict
from apeCAD.scratchpad.transport import MAX_OPS, handle
from apeCAD.section_draft import section_draft

Json = dict[str, object]


def _bars(doc: Document) -> dict[int, Bar]:
    return {bar.entity_id: bar for bar in doc.bars()}


def _sha(doc: Document) -> str:
    """The hash of the draft's `section` block: what a host keys runs by (`section_sha256`)."""
    block = section_draft(doc, version=2, commit=None)["section"]
    return hashlib.sha256(json.dumps(block, sort_keys=True).encode()).hexdigest()


def _ops_of(doc: Document) -> list[Json]:
    return [op_to_dict(op) for op in doc.ops()]


_BAR = rect_boundary_hoops().bars()[0].entity_id
_EDIT: list[Json] = [
    {"op": "AddBar", "x_mm": 150.0, "y_mm": -150.0, "designation": "Ø16"},
    {"op": "SetBarSize", "entity_ids": [_BAR], "designation": "Ø20"},
    {"op": "Translate", "entity_ids": [_BAR], "dx_mm": 5.0, "dy_mm": 0.0},
]


# --- Document.apply_all ------------------------------------------------------------------------


def test_twin_replay_grouped_and_flat_logs_give_one_draft() -> None:
    flat, grouped = rect_boundary_hoops(), rect_boundary_hoops()
    for request in _EDIT:
        catalog.apply(flat, *catalog.split_request(request))
    catalog.apply_all(grouped, _EDIT, "Edit bars")
    assert _ops_of(flat) == _ops_of(grouped)
    assert _sha(flat) == _sha(grouped)
    assert flat.entity_ids() == grouped.entity_ids()
    # The grouped log carries the transaction; replaying either gives the same draft.
    tagged = grouped.to_dict()["ops"]
    assert isinstance(tagged, list)
    tail = cast(list[Json], tagged)[-3:]
    assert {(e["txn"], e["txn_label"]) for e in tail} == {(1, "Edit bars")}
    assert all("txn" not in e for e in cast(list[Json], tagged)[:-3])
    replayed = Document.from_json(grouped.to_json())
    assert _sha(replayed) == _sha(flat) and replayed.to_dict() == grouped.to_dict()
    assert Document.from_json(flat.to_json()).to_dict() == flat.to_dict()


def test_one_undo_restores_the_section_and_the_log_and_redo_replays_it() -> None:
    doc = rect_boundary_hoops()
    before_log, before_sha = json.dumps(doc.to_dict()), _sha(doc)
    catalog.apply_all(doc, _EDIT, "Edit bars")
    after_log, after_sha = json.dumps(doc.to_dict()), _sha(doc)
    assert after_sha != before_sha
    doc.undo()
    assert json.dumps(doc.to_dict()) == before_log and _sha(doc) == before_sha
    assert [e["txn"] for e in doc.redo_log()] == [1, 1, 1]
    doc.redo()
    assert json.dumps(doc.to_dict()) == after_log and _sha(doc) == after_sha
    assert doc.redo_log() == []


def test_untagged_logs_undo_op_by_op_and_mix_with_transactions() -> None:
    doc = Document()
    doc.apply(AddBar(0.0, 0.0, "Ø16"))
    doc.apply_all([AddBar(100.0, 0.0, "Ø16"), AddBar(200.0, 0.0, "Ø16")], "two bars")
    doc.apply(AddBar(300.0, 0.0, "Ø16"))
    assert doc.transactions() == [
        {"txn": None, "label": None, "count": 1},
        {"txn": 1, "label": "two bars", "count": 2},
        {"txn": None, "label": None, "count": 1},
    ]
    counts = []
    while doc.ops():
        doc.undo()
        counts.append(len(doc.ops()))
    assert counts == [3, 1, 0]
    doc.redo()
    doc.redo()
    assert len(doc.ops()) == 3
    doc.apply(AddBar(400.0, 0.0, "Ø16"))  # a new edit clears the redo stack
    assert doc.redo_ops() == ()
    doc.apply_all([AddBar(500.0, 0.0, "Ø16")])
    assert doc.transactions()[-1] == {"txn": 2, "label": None, "count": 1}


def test_a_refused_transaction_changes_nothing_and_names_the_op() -> None:
    doc = rect_boundary_hoops()
    before = doc.to_json()
    with pytest.raises(DocumentError) as caught:
        catalog.apply_all(
            doc, [_EDIT[0], {"op": "SetBarSize", "entity_ids": [99999], "designation": "Ø20"}]
        )
    assert caught.value.op_index == 1
    assert doc.to_json() == before


def test_malformed_transaction_keys_are_refused_by_name() -> None:
    for entry, word in (
        ({"op": "AddBar", "x_mm": 0, "y_mm": 0, "designation": "Ø16", "txn": 0}, "positive"),
        ({"op": "AddBar", "x_mm": 0, "y_mm": 0, "designation": "Ø16", "txn_label": "x"}, "without"),
        (
            {"op": "AddBar", "x_mm": 0, "y_mm": 0, "designation": "Ø16", "txn": 1, "txn_label": 3},
            "string",
        ),
    ):
        with pytest.raises(DocumentError, match=word):
            Document.from_dict({"schema": "apeCAD.document.v1", "units": "mm", "ops": [entry]})


# --- transport v2, v1 byte for byte --------------------------------------------------------------


def _state(doc: Document) -> Json:
    return {"document": doc.to_dict(), "redo": doc.redo_log()}


def test_transport_v2_applies_ops_as_one_transaction_and_undo_moves_it() -> None:
    base = rect_boundary_hoops()
    request: Json = {
        "transport_version": 2,
        "action": "apply",
        "ops": _EDIT,
        "label": "Edit",
        **_state(base),
    }
    frozen = copy.deepcopy(request)
    applied = handle(request)
    assert request == frozen  # never mutated
    assert applied["ok"] is True and applied["transport_version"] == 2
    created = cast(list[object], applied["created_ids"])
    assert isinstance(created[0], int) and created[1:] == [None, None]
    assert applied["created_id"] is None  # the last op's
    undone = handle(
        {
            "transport_version": 2,
            "action": "undo",
            "document": applied["document"],
            "redo": applied["redo"],
        }
    )
    assert undone["document"] == base.to_dict()
    assert len(cast(list[object], undone["redo"])) == 3
    redone = handle(
        {
            "transport_version": 2,
            "action": "redo",
            "document": undone["document"],
            "redo": undone["redo"],
        }
    )
    assert redone["document"] == applied["document"] and redone["redo"] == []


def test_transport_v2_refusals_name_the_op_and_the_version() -> None:
    base = rect_boundary_hoops()
    bad = handle(
        {
            "transport_version": 2,
            "action": "apply",
            "ops": [_EDIT[0], {"op": "Nope"}],
            **_state(base),
        }
    )
    assert bad["ok"] is False and bad["transport_version"] == 2
    assert cast(Json, bad["error"])["op_index"] == 1
    for extra in ({"ops": _EDIT, "op": _EDIT[0]}, {"ops": []}, {"ops": _EDIT, "label": 3}):
        refused = handle({"transport_version": 2, "action": "apply", **extra, **_state(base)})
        assert refused["ok"] is False and cast(Json, refused["error"])["code"] == "INVALID_ARGUMENT"
    # v1 knows neither key.
    v1 = handle({"transport_version": 1, "action": "apply", "ops": _EDIT, **_state(base)})
    assert (
        v1["transport_version"] == 1
        and "unknown request keys" in cast(Json, v1["error"])["message"]
    )


def test_max_ops_counts_leaf_ops() -> None:
    doc = Document()
    doc.apply_all([AddBar(float(i), 0.0, "Ø16") for i in range(MAX_OPS - 1)])
    ops = [
        {"op": "AddBar", "x_mm": 5000.0 + i, "y_mm": 0.0, "designation": "Ø16"} for i in range(2)
    ]
    refused = handle({"transport_version": 2, "action": "apply", "ops": ops, **_state(doc)})
    assert cast(Json, refused["error"])["code"] == "TOO_LARGE"
    fits = handle({"transport_version": 2, "action": "apply", "ops": ops[:1], **_state(doc)})
    assert (
        fits["ok"] is True
        and len(cast(list[object], cast(Json, fits["document"])["ops"])) == MAX_OPS
    )


def test_v1_answers_are_unchanged_on_untagged_logs() -> None:
    """A v1 request on a log without transactions answers exactly as a plain replay would."""
    base = rect_boundary_hoops()
    single = handle(
        {
            "transport_version": 1,
            "action": "apply",
            "op": _EDIT[0],
            "document": base.to_dict(),
            "redo": [],
        }
    )
    plain = rect_boundary_hoops()
    catalog.apply(plain, *catalog.split_request(_EDIT[0]))
    assert single["document"] == plain.to_dict()
    assert "created_ids" not in single and "txn" not in json.dumps(single["document"])
    undone = handle(
        {"transport_version": 1, "action": "undo", "document": single["document"], "redo": []}
    )
    assert undone["document"] == base.to_dict() and undone["redo"] == [_ops_of(plain)[-1]]


# --- SetTieBars and Delete keep_parts ---


def _ids(doc: Document) -> set[int]:
    return set(doc.entity_ids())


def test_set_tie_bars_keeps_the_ids_and_the_bars_let_go() -> None:
    doc = rect_boundary_hoops()
    hoop = doc.hoops()[0]
    tie = doc.crossties()[0]
    before = _ids(doc)
    free = [b for b in doc.bars() if b.entity_id not in hoop.bar_ids][0].entity_id
    doc.set_tie_bars(tie.entity_id, [tie.bar_b_id, free])
    moved = doc.entity(tie.entity_id)
    assert isinstance(moved, Crosstie) and (moved.bar_a_id, moved.bar_b_id) == (tie.bar_b_id, free)
    assert moved.designation == tie.designation and moved.hooks == tie.hooks
    corners = hoop.bar_ids[:-1]  # drop a corner: the rest stay, by id
    doc.set_tie_bars(hoop.entity_id, corners)
    rerouted = doc.entity(hoop.entity_id)
    assert isinstance(rerouted, Hoop) and set(rerouted.bar_ids) <= set(corners)
    assert _ids(doc) == before  # id diff: nothing added, nothing removed
    with pytest.raises(DocumentError, match="exactly 2"):
        doc.set_tie_bars(tie.entity_id, list(hoop.bar_ids[:3]))
    with pytest.raises(DocumentError, match="not a hoop or a crosstie"):
        doc.set_tie_bars(free, [hoop.bar_ids[0], hoop.bar_ids[1]])
    doc.undo()
    doc.undo()
    assert doc.entity(tie.entity_id) == tie and doc.entity(hoop.entity_id) == hoop


def test_delete_keep_parts_removes_only_what_was_picked() -> None:
    doc = rect_boundary_hoops()
    hoop = doc.hoops()[0]
    ties_on_hoop = {t.entity_id for t in doc.crossties()}
    before = _ids(doc)
    doc.apply(Delete((hoop.entity_id,), keep_parts=True))
    assert _ids(doc) == before - {hoop.entity_id}  # its bars, their points, the crossties stay
    assert ties_on_hoop <= _ids(doc)
    doc.undo()
    # Without keep_parts (ADR 0029 as accepted): the bars no other tie holds go with it.
    doc.apply(Delete((hoop.entity_id,)))
    gone = before - _ids(doc)
    assert hoop.entity_id in gone and any(
        isinstance(rect_boundary_hoops().entity(i), Bar) for i in gone
    )
    doc.undo()
    # A picked bar still takes what cannot exist without it: the hoop it is a corner of.
    bar = hoop.bar_ids[0]
    doc.apply(Delete((bar,), keep_parts=True))
    assert hoop.entity_id not in _ids(doc) and bar not in _ids(doc)
    assert set(hoop.bar_ids[1:]) <= _ids(doc)


def test_delete_keep_parts_codec_is_additive() -> None:
    assert op_to_dict(Delete((5,))) == {"op": "Delete", "entity_ids": [5]}
    assert op_to_dict(Delete((5,), keep_parts=True)) == {
        "op": "Delete",
        "entity_ids": [5],
        "keep_parts": True,
    }
    assert op_to_dict(SetTieBars(9, (2, 4))) == {"op": "SetTieBars", "tie_id": 9, "bar_ids": [2, 4]}
    doc = rect_boundary_hoops()
    applied = catalog.apply(doc, "Delete", {"entity_ids": [doc.hoops()[0].entity_id]})
    assert applied.op == {"op": "Delete", "entity_ids": [doc.ops()[-1].entity_ids[0]]}  # type: ignore[union-attr]


# --- crosstie hook fields ---


def test_crosstie_hook_fields_round_trip_and_stay_out_of_old_logs() -> None:
    doc = rect_boundary_hoops()
    plain = doc.crossties()[0]
    assert "hook_90_end" not in op_to_dict(
        doc.ops()[[type(o).__name__ for o in doc.ops()].index("AddCrosstie")]
    )
    sha = _sha(doc)
    catalog.apply(
        doc,
        "SetTransverse",
        {
            "entity_ids": [plain.entity_id],
            "hooks": "135-90",
            "hook_90_end": "A",
            "extension_90_mm": 80,
        },
    )
    tie = doc.entity(plain.entity_id)
    assert isinstance(tie, Crosstie) and (tie.hook_90_end, tie.extension_90_mm) == ("A", 80.0)
    assert tie.bend_diameter_mm is None and tie.extension_135_mm is None
    assert _sha(doc) != sha  # "135-90" is in the section block; the hook detail is not
    replayed = Document.from_json(doc.to_json())
    assert replayed.entity(plain.entity_id) == tie
    catalog.apply(doc, "SetTransverse", {"entity_ids": [plain.entity_id], "hook_defaults": True})
    reset = doc.entity(plain.entity_id)
    assert (
        isinstance(reset, Crosstie) and reset.extension_90_mm is None and reset.hook_90_end == "A"
    )
    created = catalog.apply(
        doc,
        "AddCrosstie",
        {
            "bar_a_id": plain.bar_a_id,
            "bar_b_id": plain.bar_b_id,
            "designation": "Ø10",
            "spacing_mm": 100,
            "bend_diameter_mm": 50,
        },
    )
    assert created.op["bend_diameter_mm"] == 50.0 and "hook_90_end" not in created.op
    with pytest.raises(DocumentError, match="hook_90_end"):
        catalog.apply(doc, "SetTransverse", {"entity_ids": [plain.entity_id], "hook_90_end": "C"})
    with pytest.raises(DocumentError, match="crosstie's"):
        catalog.apply(
            doc, "SetTransverse", {"entity_ids": [doc.hoops()[0].entity_id], "bend_diameter_mm": 40}
        )
