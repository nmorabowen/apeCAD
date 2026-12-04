"""`list_ops`, `apply` and `split_request`: every surface sends ops through these (ADR 0028)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import cast

from apeCAD.catalog.entries import CATALOG
from apeCAD.catalog.schema import validate
from apeCAD.catalog.spec import OpSpec
from apeCAD.document import Document
from apeCAD.entities import EntityId
from apeCAD.errors import DocumentError, OpArgumentError, UnknownOpError
from apeCAD.ops import Op, op_from_dict, op_to_dict


@dataclass(frozen=True, slots=True)
class Applied:
    """One committed op. `revision` joins it in stage S2, with the revision counter."""

    op: dict[str, object]  # the committed op, with its allocated ids
    created_id: EntityId | None
    added: tuple[EntityId, ...]
    removed: tuple[EntityId, ...]

    def to_dict(self) -> dict[str, object]:
        return {
            "op": self.op,
            "created_id": self.created_id,
            "added": list(self.added),
            "removed": list(self.removed),
        }


def spec_for(name: object) -> OpSpec:
    if not isinstance(name, str):
        raise OpArgumentError(f"op must be a catalog name string, got {name!r}")
    spec = CATALOG.get(name)
    if spec is None:
        raise UnknownOpError(f"unknown op {name!r}; GET /api/ops lists the catalog")
    return spec


def list_ops(name: str | None = None) -> list[dict[str, object]]:
    """The catalog as JSON: `{name, summary, produces, params, example}` per op."""
    specs = list(CATALOG.values()) if name is None else [spec_for(name)]
    return [
        {
            "name": spec.name,
            "summary": spec.summary,
            "produces": spec.produces,
            "params": spec.params,
            "example": spec.example,
        }
        for spec in specs
    ]


def decode(name: str, params: Mapping[str, object]) -> dict[str, object]:
    """Check params against the op's schema, fill its defaults, and return the codec dict."""
    spec = spec_for(name)
    validate(spec.params, dict(params), name)
    properties = cast(dict[str, dict[str, object]], spec.params["properties"])
    payload: dict[str, object] = {"op": name}
    for field, prop in properties.items():
        if field in params:
            payload[field] = params[field]
        elif "default" in prop:
            payload[field] = prop["default"]
    return payload


def apply(document: Document, name: str, params: Mapping[str, object]) -> Applied:
    """Validate, decode and apply one op. Bad arguments raise `OpArgumentError`; a refusal
    by the document raises `DocumentError` (`REFUSED`) and changes nothing (ADR 0027)."""
    payload = decode(name, params)
    try:
        op = op_from_dict(payload)
    except (DocumentError, KeyError, TypeError, ValueError) as exc:
        raise OpArgumentError(f"{name}: {exc}") from exc
    before = document.entity_ids()
    entity = document.apply(op)
    after = document.entity_ids()
    return Applied(
        op=op_to_dict(document.ops()[-1]),
        created_id=None if entity is None else entity.entity_id,
        added=tuple(sorted(after - before)),
        removed=tuple(sorted(before - after)),
    )


def apply_all(
    document: Document, requests: Sequence[Mapping[str, object]], label: str | None = None
) -> list[Applied]:
    """Validate and decode every request, then apply them as ONE transaction
    (`Document.apply_all`, ADR 0026 Errata 3). All or nothing: a bad argument or a refusal
    raises with `op_index` set to the request's index and changes nothing. One `Applied` per
    request; `added` and `removed` are the whole transaction's, on each.

    A request may name what an earlier request of the same transaction creates as
    `{"$created": k}` (k its index) wherever an entity id goes: a hoop drawn through bars the
    same transaction places (ADR 0043 Errata 2, Proposed (prototype)). The references are
    resolved on a trial replay before anything is applied; the log records the plain ids."""
    if any(_names_created(request) for request in requests):
        requests = _resolve_created(document, requests)
    ops: list[Op] = []
    for index, request in enumerate(requests):
        try:
            name, params = split_request(request)
            payload = decode(name, params)
            try:
                ops.append(op_from_dict(payload))
            except (DocumentError, KeyError, TypeError, ValueError) as exc:
                raise OpArgumentError(f"{name}: {exc}") from exc
        except DocumentError as exc:
            exc.op_index = index
            raise
    before = document.entity_ids()
    produced = document.apply_all(ops, label)
    after = document.entity_ids()
    committed = document.ops()[len(document.ops()) - len(ops) :]
    added, removed = tuple(sorted(after - before)), tuple(sorted(before - after))
    return [
        Applied(
            op=op_to_dict(op),
            created_id=None if entity is None else entity.entity_id,
            added=added,
            removed=removed,
        )
        for op, entity in zip(committed, produced, strict=True)
    ]


def split_request(body: Mapping[str, object]) -> tuple[str, dict[str, object]]:
    """Read an op request: flat `{"op": name, ...params}` or `{"op": name, "params": {...}}`."""
    name = body.get("op")
    if not isinstance(name, str):
        raise OpArgumentError(f"op must be a catalog name string, got {name!r}")
    if "params" in body:
        extra = sorted(set(body) - {"op", "params"})
        if extra:
            raise OpArgumentError(f"with params, the request takes only op and params: {extra}")
        params = body["params"]
        if not isinstance(params, dict):
            raise OpArgumentError(f"params must be an object, got {params!r}")
        return name, dict(cast(dict[str, object], params))
    return name, {key: value for key, value in body.items() if key != "op"}


CREATED_REF = "$created"
"""The key of a reference to the entity an earlier op of the same transaction creates."""


def _names_created(value: object) -> bool:
    if isinstance(value, Mapping):
        mapping = cast(Mapping[str, object], value)
        return CREATED_REF in mapping or any(_names_created(v) for v in mapping.values())
    if isinstance(value, list):
        return any(_names_created(v) for v in cast(list[object], value))
    return False


def _substitute(value: object, created: Sequence[EntityId | None], index: int) -> object:
    if isinstance(value, Mapping):
        mapping = cast(Mapping[str, object], value)
        if CREATED_REF in mapping:
            k = mapping[CREATED_REF]
            if len(mapping) != 1 or not isinstance(k, int) or isinstance(k, bool):
                raise OpArgumentError(
                    f"a reference is {{{CREATED_REF!r}: k}}, k an op index; got {dict(mapping)!r}"
                )
            if not 0 <= k < index:
                raise OpArgumentError(
                    f"{{{CREATED_REF!r}: {k}}} must name an earlier op of this transaction"
                    f" (0 to {index - 1}), not op {k}"
                )
            found = created[k]
            if found is None:
                raise OpArgumentError(f"op {k} of this transaction creates no entity to refer to")
            return found
        return {key: _substitute(v, created, index) for key, v in mapping.items()}
    if isinstance(value, list):
        return [_substitute(v, created, index) for v in cast(list[object], value)]
    return value


def _resolve_created(
    document: Document, requests: Sequence[Mapping[str, object]]
) -> list[Mapping[str, object]]:
    """The requests with every `{"$created": k}` replaced by the id op k creates, found by
    applying them in turn to a replayed copy (ids are allocated deterministically, so the real
    transaction allocates the same ones). Raises with `op_index` set; changes nothing."""
    trial = Document.from_dict(document.to_dict())
    created: list[EntityId | None] = []
    resolved: list[Mapping[str, object]] = []
    for index, request in enumerate(requests):
        try:
            plain = cast(Mapping[str, object], _substitute(request, created, index))
            name, params = split_request(plain)
            payload = decode(name, params)
            try:
                op = op_from_dict(payload)
            except (DocumentError, KeyError, TypeError, ValueError) as exc:
                raise OpArgumentError(f"{name}: {exc}") from exc
            entity = trial.apply(op)
        except DocumentError as exc:
            exc.op_index = index
            raise
        created.append(None if entity is None else entity.entity_id)
        resolved.append(plain)
    return resolved
