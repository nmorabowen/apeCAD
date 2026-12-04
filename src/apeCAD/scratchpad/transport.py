"""The stateless section transport: `handle(request) -> response` (ADR 0026, stage C5/C10).

A request carries the client's whole state, so a host keeps nothing between calls:

    {transport_version, action, document, redo, op?, payload?, version?}

`document` is an ops log (`Document.to_dict()`) and `redo` the redo stack as op dicts, next
redo first (`Document.redo_ops()`). Either may be omitted or null for a new, empty document.
The actions:

- `scene`: replay and return the state unchanged.
- `apply`: apply `op`, a catalog request `{"op": name, ...params}` (the `/api/op` body).
- `undo`, `redo`: one step.
- `load`: replace the state with `payload`, an ops log, an `apeCAD.section-draft`, or an
  `apeCAD.section-seed`. `document` and `redo` are not read. A draft's reopen warnings come
  back as `warnings`.
- `draft`: the state plus `draft`, the ADR 0025 section-draft. `version` is 1 (the default,
  also when absent or null) or 2 (ADR 0039 Errata 1); any other value is refused by name, as
  is `version` on any other action.
- `seed`: replace the state with `payload`, an `apeCAD.section-seed` v1 (stage C10).

A success is `{ok: true, status: 200, transport_version, document, redo, scene}`, plus
`created_id` (apply), `draft` (draft) or `warnings` (load). Every refusal, a malformed request
included, is `{ok: false, status: 422, transport_version, error: {code, message}}`. A host
answers with HTTP status `status` (P8).

**Transport v2** (ADR 0026 Errata 3, Proposed (prototype)). A request may name
`transport_version: 2`; the response then names 2 too. v2 adds two request keys: `ops`, a
list of catalog requests that `apply` applies as ONE transaction (`catalog.apply_all`, one
log transaction, one `undo` step), and `label`, its name (`txn_label`). A v2 `apply` takes
`ops` or `op`, not both, and answers `created_ids` (one per op, null for an op that produces
none) beside `created_id` (the last op's). A v2 refusal of one op of `ops` names it in
`error.op_index`. `undo` and `redo` step a whole transaction in either version; a log with no
transactions steps op by op. `MAX_OPS` counts leaf ops: a v2 `apply` is refused when the log
plus `ops` would pass it. A v1 request is answered byte for byte as before; `ops` and `label`
are unknown keys there.

`handle` reads its argument and never mutates it, and keeps no state: a host needs only
`from apeCAD.scratchpad.transport import handle`. It must not import `scratchpad.server`
(tests/test_transport.py).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import cast

from apeCAD import catalog
from apeCAD.document import Document
from apeCAD.errors import INVALID_ARGUMENT, TOO_LARGE, DocumentError, OpArgumentError
from apeCAD.ops import op_to_dict
from apeCAD.scratchpad.payload import scene_payload
from apeCAD.section.draft import DRAFT_SCHEMA, SEED_SCHEMA
from apeCAD.section_draft import (
    document_from_draft,
    document_from_section_seed,
    section_draft,
)
from apeCAD.unreadable import refusing_unreadable

Json = dict[str, object]

TRANSPORT_VERSION = 1
"""The request and response shape of v1, the default a host speaks."""

TRANSPORT_VERSIONS = (1, 2)
"""Every version answered: v1 byte for byte, and v2 (transactions). Any other is refused."""

MAX_OPS = 2000
"""Most ops one request may carry, log plus redo stack; a log may not grow past it either.
Above it the transport refuses (`TOO_LARGE`), never truncates (ADR 0026 decision 3)."""

ACTIONS = ("scene", "apply", "undo", "redo", "load", "draft", "seed")

_KEYS = frozenset(
    {"transport_version", "action", "document", "redo", "op", "payload", "version"}
)
_KEYS_V2 = _KEYS | {"ops", "label"}


class _Refusal(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def refusal(code: str, message: str, *, transport_version: int = TRANSPORT_VERSION) -> Json:
    """The 422 body. A host uses it for a request it could not even parse as JSON."""
    return {
        "ok": False,
        "status": 422,
        "transport_version": transport_version,
        "error": {"code": code, "message": message},
    }


def handle(request: object) -> Json:
    """Run one transport request; see the module docstring for the contract."""
    answer = _version_of(request)
    try:
        with refusing_unreadable("request", lambda: request, OpArgumentError):
            return _handle(_object(request, "the request"))
    except _Refusal as exc:
        return refusal(exc.code, str(exc), transport_version=answer)
    except DocumentError as exc:
        body = refusal(exc.code, str(exc), transport_version=answer)
        if answer == 2 and exc.op_index is not None:
            cast(Json, body["error"])["op_index"] = exc.op_index
        return body
    except (KeyError, TypeError, ValueError) as exc:  # an op dict that does not decode
        return refusal(INVALID_ARGUMENT, f"malformed op: {exc}", transport_version=answer)


def _version_of(request: object) -> int:
    """The version a refusal names: 2 for a well-formed v2 request, else v1's."""
    if isinstance(request, Mapping):
        version = cast(Mapping[object, object], request).get("transport_version")
        if type(version) is int and version == 2:
            return 2
    return TRANSPORT_VERSION


def _handle(request: Json) -> Json:
    version = request.get("transport_version")
    v2 = type(version) is int and version == 2
    extra = sorted(set(request) - (_KEYS_V2 if v2 else _KEYS))
    if extra:
        raise _Refusal(INVALID_ARGUMENT, f"unknown request keys {extra}")
    if type(version) is not int or version not in TRANSPORT_VERSIONS:
        raise _Refusal(
            INVALID_ARGUMENT,
            f"transport_version {version!r} is not supported, expected 1 or 2",
        )
    action = request.get("action")
    if action not in ACTIONS:
        raise _Refusal(INVALID_ARGUMENT, f"unknown action {action!r}, expected one of {ACTIONS}")
    answer = 2 if v2 else TRANSPORT_VERSION
    if request.get("version") is not None and action != "draft":
        raise _Refusal(INVALID_ARGUMENT, f"version belongs to action 'draft', not {action!r}")
    if action != "apply" and ("ops" in request or "label" in request):
        raise _Refusal(INVALID_ARGUMENT, f"ops and label belong to action 'apply', not {action!r}")
    if action == "seed":
        return _seed(request.get("payload"), answer)
    if action == "load":
        return _load(request.get("payload"), answer)
    document = _restore(request.get("document"), request.get("redo"))
    extras: Json = {}
    if action == "apply" and v2 and "ops" in request:
        extras.update(_apply_v2(document, request))
    elif action == "apply":
        if "label" in request:
            raise _Refusal(INVALID_ARGUMENT, "label names a transaction: send it with ops")
        if len(document.ops()) >= MAX_OPS:
            raise _Refusal(TOO_LARGE, f"the log is at MAX_OPS ({MAX_OPS}); nothing applied")
        name, params = catalog.split_request(_object(request.get("op"), "op"))
        extras["created_id"] = catalog.apply(document, name, params).created_id
        if v2:
            extras["created_ids"] = [extras["created_id"]]
    elif action == "undo":
        document.undo()
    elif action == "redo":
        document.redo()
    elif action == "draft":
        extras["draft"] = section_draft(document, version=request.get("version"))
    return _state(document, extras, answer)


def _apply_v2(document: Document, request: Json) -> Json:
    """v2 `apply` with `ops`: one transaction, all or nothing (`catalog.apply_all`)."""
    if "op" in request:
        raise _Refusal(INVALID_ARGUMENT, "apply takes op or ops, not both")
    raw = request.get("ops")
    if not isinstance(raw, list) or not raw:
        raise _Refusal(INVALID_ARGUMENT, "ops must be a non-empty list of op requests")
    label = request.get("label")
    if label is not None and not isinstance(label, str):
        raise _Refusal(INVALID_ARGUMENT, f"label must be a string or null, got {label!r}")
    requests = [_object(item, f"ops[{i}]") for i, item in enumerate(cast(list[object], raw))]
    if len(document.ops()) + len(requests) > MAX_OPS:
        raise _Refusal(
            TOO_LARGE,
            f"{len(requests)} ops on a {len(document.ops())}-op log would pass MAX_OPS "
            f"({MAX_OPS}); nothing applied",
        )
    applied = catalog.apply_all(document, requests, label)
    created = [item.created_id for item in applied]
    return {"created_id": created[-1], "created_ids": created}


def _seed(payload: object, version: int = TRANSPORT_VERSION) -> Json:
    body = _object(payload, "seed payload")
    document = document_from_section_seed(body)
    _check_size([op_to_dict(op) for op in document.ops()], None)
    return _state(document, {}, version)


def _load(payload: object, version: int = TRANSPORT_VERSION) -> Json:
    body = _object(payload, "load payload")
    if body.get("schema") == DRAFT_SCHEMA:
        nested = body.get("document")
        _check_size(cast(Json, nested).get("ops") if isinstance(nested, dict) else None, None)
        document, warnings = document_from_draft(body)
        return _state(document, {"warnings": warnings}, version)
    if body.get("schema") == SEED_SCHEMA:
        return _seed(body, version)
    _check_size(body.get("ops"), None)
    return _state(Document.from_dict(body), {}, version)


def _restore(raw_document: object, raw_redo: object) -> Document:
    redo: list[object] = []
    if raw_redo is not None:
        if not isinstance(raw_redo, list):
            raise _Refusal(INVALID_ARGUMENT, "redo must be a list of ops or null")
        redo = cast(list[object], raw_redo)
    if raw_document is None:
        _check_size([], redo)
        return Document.from_dict(Document().to_dict(), redo=redo)
    body = _object(raw_document, "document")
    _check_size(body.get("ops"), redo)
    return Document.from_dict(body, redo=redo)


def _check_size(ops: object, redo: list[object] | None) -> None:
    count = (len(cast(list[object], ops)) if isinstance(ops, list) else 0) + len(redo or [])
    if count > MAX_OPS:
        raise _Refusal(
            TOO_LARGE, f"a request carries at most {MAX_OPS} ops (log plus redo), got {count}"
        )


def _state(document: Document, extras: Json, version: int = TRANSPORT_VERSION) -> Json:
    response: Json = {
        "ok": True,
        "status": 200,
        "transport_version": version,
        "document": document.to_dict(),
        "redo": document.redo_log(),
        "scene": scene_payload(document),
    }
    response.update(extras)
    return response


def _object(value: object, what: str) -> Json:
    if not isinstance(value, Mapping):
        raise _Refusal(INVALID_ARGUMENT, f"{what} must be a JSON object")
    source = cast(Mapping[object, object], value)
    typed: Json = {}
    for key, item in source.items():
        if not isinstance(key, str):
            raise _Refusal(INVALID_ARGUMENT, f"{what} keys must be strings")
        typed[key] = item
    return typed
