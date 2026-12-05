"""Kernel-free spatial draft. The ops log is the only writer.

**Transactions** (ADR 0026 Errata 3, Proposed (prototype)). `apply_all(ops, label)` applies a
list of ops all or nothing and logs them as one transaction: each of its log entries carries
`"txn": n` (a positive int, one per transaction, rising) and, when a label was given,
`"txn_label"`. `undo()` and `redo()` step a whole transaction; an untagged entry (every entry
`apply` writes, and every log written before transactions) is a step of its own, so an
untagged log undoes op by op, as before. Transactions never nest, and the log stays a flat
list of leaf ops, so `MAX_OPS` counts leaves. Replaying a tagged log gives the draft of the
same ops untagged: the tags change no geometry and no id.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import cast

from apeCAD.brep import BrepIndex, build_brep
from apeCAD.draft.dispatch import apply_op
from apeCAD.draft.invariants import check_state
from apeCAD.draft.state import DraftState, produced_id
from apeCAD.entities import (
    Arc,
    Bar,
    Bezier,
    Box,
    Circle,
    CircularTie,
    ConcreteFace,
    ConstructionLine,
    CoverGuide,
    Crosstie,
    Dimension,
    Ellipse,
    Entity,
    EntityId,
    Face,
    Hoop,
    Line,
    Point,
    Polyline,
    SectionFace,
    SectionTemplate,
    Solid,
    WallLeg,
)
from apeCAD.errors import DocumentError
from apeCAD.frame import FrameGraph, document_to_frame
from apeCAD.ops import (
    SCHEMA_ID,
    SUPPORTED_SCHEMA_IDS,
    UNITS,
    AddBarRow,
    AddBarsAlongEdge,
    AddBarsOnCircle,
    AddFaceHole,
    AddLineChain,
    ArrayLinear,
    ArrayPolar,
    ClearBarMaterial,
    Delete,
    EditSectionTemplate,
    ExplodeSectionTemplate,
    Mirror,
    Op,
    Rotate,
    SetBarSize,
    SetLabel,
    SetLegReinforcement,
    SetMaterial,
    SetTemplateMaterial,
    SetTieBars,
    SetTransverse,
    Sew,
    Simplify,
    Tag,
    Translate,
    op_from_dict,
    op_to_dict,
)
from apeCAD.section.lint import LintWarning, lint_section
from apeCAD.typed_annotation_ops import AnnotationTypedOps
from apeCAD.typed_section_ops import SectionTypedOps
from apeCAD.typed_template_ops import TemplateTypedOps
from apeCAD.unreadable import refusing_unreadable


class Document(TemplateTypedOps, SectionTypedOps, AnnotationTypedOps):
    """In-memory scratchpad. Mutate only through ops; JSON replays the log."""

    def __init__(self) -> None:
        self._ops: list[Op] = []
        self._txns: list[Txn | None] = []  # beside `_ops`: each entry's transaction
        self._redo: list[tuple[Op, Txn | None]] = []  # the next redo last
        self._state = DraftState()

    def undo(self) -> None:
        """Undo the newest step: a whole transaction, or one untagged op."""
        if not self._ops:
            raise DocumentError("nothing to undo")
        txn = self._txns[-1]
        while True:
            self._redo.append((self._ops.pop(), self._txns.pop()))
            if txn is None or not self._txns or not _same_txn(self._txns[-1], txn):
                break
        self._rebuild()

    def redo(self) -> None:
        """Redo the step undone last: a whole transaction, or one untagged op."""
        if not self._redo:
            raise DocumentError("nothing to redo")
        txn = self._redo[-1][1]
        if txn is None:
            self._apply(self._redo[-1][0], from_redo=True)
            return
        count = 0
        while count < len(self._redo) and _same_txn(self._redo[-1 - count][1], txn):
            count += 1
        group = [self._redo[-1 - i][0] for i in range(count)]
        self._commit_group(group, txn)
        del self._redo[len(self._redo) - count :]

    def entity(self, entity_id: EntityId) -> Entity:
        return self._state.entity(entity_id)

    def entity_ids(self) -> frozenset[EntityId]:
        return frozenset(self._state.entities)

    def entity_by_label(self, label: str) -> Entity:
        try:
            entity_id = self._state.labels[label]
        except KeyError as exc:
            raise DocumentError(f"unknown label {label!r}") from exc
        return self._state.entities[entity_id]

    def points(self) -> tuple[Point, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Point))

    def lines(self) -> tuple[Line, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Line))

    def polylines(self) -> tuple[Polyline, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Polyline))

    def boxes(self) -> tuple[Box, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Box))

    def faces(self) -> tuple[Face, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Face))

    def solids(self) -> tuple[Solid, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Solid))

    def circles(self) -> tuple[Circle, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Circle))

    def arcs(self) -> tuple[Arc, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Arc))

    def ellipses(self) -> tuple[Ellipse, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Ellipse))

    def beziers(self) -> tuple[Bezier, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Bezier))

    def concrete_faces(self) -> tuple[ConcreteFace, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, ConcreteFace))

    def bars(self) -> tuple[Bar, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Bar))

    def hoops(self) -> tuple[Hoop, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Hoop))

    def crossties(self) -> tuple[Crosstie, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, Crosstie))

    def wall_legs(self) -> tuple[WallLeg, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, WallLeg))

    def cover_guides(self) -> tuple[CoverGuide, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, CoverGuide))

    def section_faces(self) -> tuple[SectionFace, ...]:
        """The v2 faces (ADR 0039): concrete, steel and void, rings or circles, with holes."""
        return tuple(e for e in self._state.ordered() if isinstance(e, SectionFace))

    def circular_ties(self) -> tuple[CircularTie, ...]:
        return tuple(e for e in self._state.ordered() if isinstance(e, CircularTie))

    def construction_lines(self) -> tuple[ConstructionLine, ...]:
        """The Construction layer's lines (ADR 0044), by id; never part of the section."""
        return tuple(e for e in self._state.ordered() if isinstance(e, ConstructionLine))

    def dimensions(self) -> tuple[Dimension, ...]:
        """The Construction layer's dimensions (ADR 0044), by id."""
        return tuple(e for e in self._state.ordered() if isinstance(e, Dimension))

    def section_templates(self) -> tuple[SectionTemplate, ...]:
        """The section templates (ADR 0040), by id."""
        return self._state.templates()

    def section_lint(self) -> tuple[LintWarning, ...]:
        """Section drawing warnings (`section.lint`); returned, never raised. The
        section-draft's `warnings[]` reads them (ADR 0025)."""
        return lint_section(self._state.entities)

    def brep(self) -> BrepIndex:
        """Evaluated vertex/edge/face/solid graph (ADR 0018)."""
        return build_brep(self._state.entities)

    def tags(self) -> dict[str, frozenset[EntityId]]:
        return {name: frozenset(ids) for name, ids in sorted(self._state.tags.items())}

    def tagged(self, name: str) -> frozenset[EntityId]:
        return frozenset(self._state.tags.get(name, set()))

    def ops(self) -> tuple[Op, ...]:
        return tuple(self._ops)

    def redo_ops(self) -> tuple[Op, ...]:
        """The redo stack, next redo first: `redo()` applies `redo_ops()[0]` (and the rest of
        its transaction). Pass `redo_log()` back as `from_dict(..., redo=...)` so a stateless
        host round-trips undo (ADR 0026); it carries the transaction keys."""
        return tuple(op for op, _txn in reversed(self._redo))

    def log(self) -> list[dict[str, object]]:
        """The ops log as JSON entries: each op's dict, plus its transaction keys if any."""
        return [_entry(op, txn) for op, txn in zip(self._ops, self._txns, strict=True)]

    def redo_log(self) -> list[dict[str, object]]:
        """The redo stack as JSON entries, next redo first, with their transaction keys."""
        return [_entry(op, txn) for op, txn in reversed(self._redo)]

    def transactions(self) -> list[dict[str, object]]:
        """The log's steps, oldest first: `{txn, label, count}` for a transaction (`txn` its
        number, `label` or null) and `{txn: null, label: null, count: 1}` for an untagged op."""
        steps: list[dict[str, object]] = []
        previous: Txn | None = None
        for txn in self._txns:
            if txn is not None and previous is not None and _same_txn(txn, previous):
                count = cast(int, steps[-1]["count"])
                steps[-1]["count"] = count + 1
            else:
                steps.append(
                    {
                        "txn": None if txn is None else txn[0],
                        "label": None if txn is None else txn[1],
                        "count": 1,
                    }
                )
            previous = txn
        return steps

    def to_frame(self) -> FrameGraph:
        """Project points/lines/polylines into a millimetre frame graph."""
        return document_to_frame(self)

    def apply(self, op: Op) -> Entity | None:
        """Apply one typed operation. The scratchpad client uses this. Logged untagged."""
        return self._apply(op)

    def apply_all(self, ops: Sequence[Op], label: str | None = None) -> tuple[Entity | None, ...]:
        """Apply `ops` in order, all or nothing, as ONE transaction (one undo step).

        The draft is the one `apply` gives for each op in turn (each op is guarded as `apply`
        guards it). A refusal raises the op's own error with `op_index` set and changes
        nothing. Returns what each op produced, as `apply` does. `label` names the step
        (`txn_label`); an empty label is none. Clears the redo stack.
        """
        if len(ops) == 0:
            raise DocumentError("a transaction needs at least one op")
        if label is not None and not isinstance(label, str):  # pyright: ignore[reportUnnecessaryIsInstance]
            raise DocumentError(f"a transaction label must be a string, got {label!r}")
        txn: Txn = (self._next_txn(), label or None)
        produced = self._commit_group(list(ops), txn)
        self._redo.clear()
        return produced

    def to_dict(self) -> dict[str, object]:
        return {
            "schema": SCHEMA_ID,
            "units": UNITS,
            "ops": self.log(),
        }

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), indent=2, sort_keys=False) + "\n"

    @classmethod
    def from_dict(
        cls, payload: dict[str, object], *, redo: Sequence[object] | None = None
    ) -> Document:
        """Replay a document's ops log. `redo` is a redo stack as op dicts, next redo first
        (the order of `redo_ops()`); its ops are decoded here and replayed only by `redo()`.
        """
        schema = payload.get("schema")
        if schema not in SUPPORTED_SCHEMA_IDS:
            raise DocumentError(
                f"unsupported schema {schema!r}, expected one of {SUPPORTED_SCHEMA_IDS!r}"
            )
        units = payload.get("units")
        if units != UNITS:
            raise DocumentError(f"unsupported units {units!r}, expected {UNITS!r}")
        raw_ops = payload.get("ops")
        if not isinstance(raw_ops, list):
            raise DocumentError("ops must be a list")
        document = cls()
        with refusing_unreadable("document", lambda: payload, DocumentError):
            entries = [_decode_entry(raw) for raw in cast(list[object], raw_ops)]
            document._replay([op for op, _txn in entries], [txn for _op, txn in entries])
        if redo is not None:
            with refusing_unreadable("redo", lambda: redo, DocumentError):
                stack = [_decode_entry(raw) for raw in redo]
            document._redo = list(reversed(stack))
        return document

    @classmethod
    def from_json(cls, text: str) -> Document:
        try:
            parsed: object = json.loads(text)
        except RecursionError:  # the parser's own stack, at a depth that depends on the Python
            raise DocumentError("document JSON is nested too deeply to parse") from None
        return cls.from_dict(_as_string_dict(parsed))

    def _apply(self, op: Op, *, from_redo: bool = False) -> Entity | None:
        """Run the op on a trial copy; commit only if it succeeds and passes the guard."""
        trial = self._state.copy()
        committed = _run(trial, op)
        check_state(self._state, trial)
        self._state = trial
        self._ops.append(committed)
        self._txns.append(None if not from_redo else self._redo[-1][1])
        if from_redo:
            self._redo.pop()
        else:
            self._redo.clear()
        return _product(self._state, committed)

    def _commit_group(self, ops: list[Op], txn: Txn) -> tuple[Entity | None, ...]:
        """Run `ops` on trial copies, one guard per op as `_apply`; commit all or none."""
        current = self._state
        committed: list[Op] = []
        for index, op in enumerate(ops):
            trial = current.copy()
            try:
                done = _run(trial, op)
                check_state(current, trial)
            except DocumentError as exc:
                exc.op_index = index
                raise
            committed.append(done)
            current = trial
        self._state = current
        self._ops.extend(committed)
        self._txns.extend([txn] * len(committed))
        return tuple(_product(current, op) for op in committed)

    def _next_txn(self) -> int:
        numbers = [txn[0] for txn in self._txns if txn is not None]
        numbers += [txn[0] for _op, txn in self._redo if txn is not None]
        return max(numbers, default=0) + 1

    def _rebuild(self) -> None:
        self._replay(list(self._ops), list(self._txns))

    def _replay(self, ops: list[Op], txns: list[Txn | None] | None = None) -> None:
        """Rebuild from a whole log into a fresh state; one guard at the end keeps it linear."""
        fresh = DraftState()
        committed = [_run(fresh, op) for op in ops]
        check_state(DraftState(), fresh)
        self._state = fresh
        self._ops = committed
        self._txns = list(txns) if txns is not None else [None] * len(committed)


Txn = tuple[int, str | None]
"""A log entry's transaction: its number and its label (or None)."""

TXN_KEY = "txn"
TXN_LABEL_KEY = "txn_label"


def _same_txn(a: Txn | None, b: Txn | None) -> bool:
    return a is not None and b is not None and a[0] == b[0]


def _entry(op: Op, txn: Txn | None) -> dict[str, object]:
    entry = op_to_dict(op)
    if txn is not None:
        entry[TXN_KEY] = txn[0]
        if txn[1] is not None:
            entry[TXN_LABEL_KEY] = txn[1]
    return entry


def _decode_entry(raw: object) -> tuple[Op, Txn | None]:
    """One log entry: the op, and its transaction keys (refused by name when malformed)."""
    entry = _as_string_dict(raw)
    if TXN_KEY not in entry:
        if TXN_LABEL_KEY in entry:
            raise DocumentError(f"a log entry has {TXN_LABEL_KEY!r} without {TXN_KEY!r}")
        return op_from_dict(entry), None
    number = entry.pop(TXN_KEY)
    label = entry.pop(TXN_LABEL_KEY, None)
    if type(number) is not int or number < 1:
        raise DocumentError(f"a log entry's {TXN_KEY!r} must be a positive integer, got {number!r}")
    if label is not None and not isinstance(label, str):
        raise DocumentError(f"a log entry's {TXN_LABEL_KEY!r} must be a string, got {label!r}")
    return op_from_dict(entry), (number, label)


def _product(state: DraftState, committed: Op) -> Entity | None:
    if isinstance(committed, _NO_PRODUCT):
        return None
    return state.entities[produced_id(committed)]


def _run(state: DraftState, op: Op) -> Op:
    try:
        return apply_op(state, op)
    except ArithmeticError as exc:  # float overflow is a refusal, not a crash
        raise DocumentError(f"{type(op).__name__} is out of range: {exc}") from exc


_NO_PRODUCT = (
    AddLineChain,
    Tag,
    Translate,
    Rotate,
    Mirror,
    Sew,
    Simplify,
    ArrayLinear,
    ArrayPolar,
    Delete,
    SetLabel,
    SetBarSize,
    SetMaterial,
    SetTransverse,
    SetTieBars,
    SetLegReinforcement,
    AddBarRow,
    AddBarsAlongEdge,
    AddBarsOnCircle,
    AddFaceHole,
    EditSectionTemplate,
    ExplodeSectionTemplate,
    ClearBarMaterial,
    SetTemplateMaterial,
)
"""Ops that change the draft without producing exactly one entity to return."""


def _as_string_dict(payload: object) -> dict[str, object]:
    if not isinstance(payload, dict):
        raise DocumentError(f"each op must be an object, got {payload!r}")
    source = cast(dict[object, object], payload)
    typed: dict[str, object] = {}
    for raw_key, raw_value in source.items():
        if not isinstance(raw_key, str):
            raise DocumentError(f"op keys must be strings, got {raw_key!r}")
        typed[raw_key] = raw_value
    return typed
